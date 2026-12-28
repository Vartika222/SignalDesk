"""Is the wording clear enough to publish "raised" or "lowered"?

The model's label alone is not. A label goes out only when the release itself says the same thing in one
of two ways, and nothing in the whole release says the opposite, in words, numbers or a guidance table:
- in words:   "raises full-year revenue guidance", "our outlook has been lowered"
- in numbers: "now expects EPS of $2.40 to $2.60, compared to its previous guidance of $2.10 to $2.30"
Everything else is "not_sure". No model is involved here: this is the part that must be trusted.

live-v1 failed its accuracy test on 2026 releases (docs/PRD.md, 24 Dec 2026). live-v2 fixes the kinds of
mistake it made and was built on 2019-2025 releases. Its own test is on releases filed from January 2027.
"""

from __future__ import annotations

import logging
import re
from datetime import date

import psycopg

from signaldesk.config import settings
from signaldesk.guidance import KIND, RE_BOILERPLATE, RE_SENTENCE, Signal, extract, find_passage
from signaldesk.llm import Backend, default_backend
from signaldesk.parse import RE_SAFE_HARBOR, html_to_text

log = logging.getLogger(__name__)

NOT_SURE = "not_sure"
VERSION = "live-v2"  # frozen before any 2027 release; change it with any change to the rule

_NOUN = r"(?:guidance|outlook|forecasts?)"
_UP = r"(?:rais(?:es?|ed|ing)|increas(?:es?|ed|ing)|lift(?:s|ed|ing)?|boost(?:s|ed|ing)?|hik(?:es?|ed|ing))"
_DOWN = r"(?:lower(?:s|ed|ing)|reduc(?:es?|ed|ing)|cut(?:s|ting)?|trim(?:s|med|ming)?|decreas(?:es?|ed|ing))"
_GAP = r"([^.;•|]{0,90}?)"
_WORDS = {
    way: (re.compile(rf"\b{verb}\b{_GAP}\b{_NOUN}\b", re.I),                       # raises ... guidance
          re.compile(rf"([^.;•|]{{0,60}}\b{_NOUN}\b(?:[^.;•|]{{0,70}}?\b(?:is|are|was|were|been|being))?\s*:?\s*){past}\b"
                     r"(?! than)", re.I))  # guidance ... has been raised
    for way, verb, past in (("raised", _UP, r"(?:raised|increased|lifted|boosted)"),
                            ("lowered", _DOWN, r"(?:lowered|reduced|cut|trimmed|decreased)"))
}
# A higher forecast for these is not good news about results, and a lower one is not bad news.
_NOT_RESULTS = re.compile(
    r"\b(capex|capital|expen(?:se|ses|ditures?)|costs?|spend|spending|debt|leverage|tax|interest(?![- ]rate)|"
    r"dividends?|repurchases?|buybacks?|share count|shares outstanding|emissions?|synerg\w+|headcount|charges?|"
    r"savings|depreciation|amortization|sbc|sg&a|g&a|loe|proceeds|dispositions?|acquisitions?|oil price|"
    r"rig count)\b", re.I)
_RESULTS = re.compile(
    r"\b(revenues?|sales|eps|earnings|income|ebitda\w*|margins?|ffo\w*|affo\w*|noi|cash flows?|profits?|"
    r"production|volumes?|bookings|billings|growth|arr|full[- ]year|fiscal|annual)\b", re.I)
_SKIP = re.compile(
    r"\b(moody|fitch|s&p global|credit rating|ratings?|impairments?|fair value|goodwill|"
    r"previously (?:raised|increased|lowered|reduced)|continues? to expect|to account for|mitigat\w+|"
    r"more than offset|compared (?:to|with) the \w+ quarter of)\b", re.I)
_WRITE_DOWN = re.compile(r"\b(impairments?|goodwill|carrying value|fair value)\b", re.I)
# "We lowered our guidance on October 10th" reports an earlier change.
_EARLIER = re.compile(r"^[^.;]{0,40}\b(?:on|in|last)\s(?:jan|feb|mar|apr|may|june?|july?|aug|sep|oct|nov|dec|"
                      r"month|quarter)", re.I)
_EARLY = re.compile(r"\bpreliminary (?:results|financial|unaudited|net|q[1-4]|"
                    r"(?:first|second|third|fourth)[- ]quarter)", re.I)
# Words between verb and noun that show the verb belongs to something else.
_OTHER = re.compile(
    r"\b(compared|versus|than|consistent|exceed\w*|reflect\w*|due|despite|against|above|below|reaffirm\w*|"
    r"reiterat\w*|maintain\w*|unchanged|confidence|end of|year[- ]over[- ]year|visibility|resum\w+|introduc\w+|"
    r"issu\w+)\b|\$|\d\s?(?:%|percent)", re.I)

# "Reiterates its increased guidance" is not a new increase.
_KEPT = re.compile(r"\b(?:reaffirm|reiterat|maintain)\w*\s+(?:its|our|the)?\s*$", re.I)
MAX_SENTENCE = 400  # longer ones are run-together headers and tables, where words sit next to strangers

_NUM = r"\(?-?\$?\s?\d[\d,]*(?:\.\d+)?\)?"
_UNIT = r"\s?(?:%|percent|billion|million|bps|basis points|cents)?"
_VALUE = re.compile(rf"({_NUM})({_UNIT})(?:\s?(?:to|-|–|—|and)\s?({_NUM})({_UNIT}))?", re.I)
_PRIOR = re.compile(r"\b(?:compared (?:to|with)|versus|vs\.?|from|up from|down from|than)\b[^.;|]{0,40}?"
                    r"\b(?:previous(?:ly)?|prior|original|earlier|initial)\b"
                    r"(?![\s-]+(?:year|quarter|period|fiscal))[^.;|\d$]{0,80}", re.I)

_RANGE = rf"{_NUM}{_UNIT}\s?(?:to|-|–|—|and)\s?{_NUM}{_UNIT}"
_REVISED = re.compile(r"\b(?:revis|updat|chang|adjust|narrow|rais|lower|increas|reduc|previous)", re.I)
_OLD_TO_NEW = re.compile(rf"\b(?:from|range of)\s({_RANGE})\sto\s({_RANGE})", re.I)
_NEW_FROM_OLD = re.compile(rf"({_RANGE})[\s,]+from\s({_RANGE})", re.I)
_FROM_PREVIOUS = re.compile(rf"({_NUM}{_UNIT})[\s,]+from\s(?:approximately\s|about\s|~)?({_NUM}{_UNIT})\s"
                            r"(?:previous|prior)", re.I)
# With these a bigger number is worse.
_SHRINK = re.compile(r"\b(declin\w+|decreas\w+|loss(?:es)?|down(?! from))\b", re.I)
_WORSE_IF_HIGHER = re.compile(r"\bratio\b|\bchurn\b|\bvacanc|\bimpact\b|\bheadwind", re.I)


def _value(m: re.Match) -> tuple[float, float, str] | None:
    """(low, high, unit) of a figure or a range."""
    def num(s: str) -> float:
        return float(re.sub(r"[^\d.]", "", s).rstrip(".")) * (-1 if s.strip()[0] in "(-" else 1)

    units = [u.strip().lower().replace("percent", "%") for u in (m[2], m[4]) if u and u.strip()]
    if len(set(units)) > 1:
        return None
    a = num(m[1])
    b = num(m[3]) if m[3] else a
    unit = units[0] if units else ("$" if "$" in m[0] else "")
    return min(a, b), max(a, b), unit


def _figures(text: str) -> list[re.Match]:
    return [m for m in _VALUE.finditer(text)
            if not re.fullmatch(r"(?:19|20)\d\d", m[0].strip()) and any(c.isdigit() for c in m[1])]


def _by_numbers(sentence: str) -> str | None:
    """Compare the new figure with the earlier forecast the sentence itself quotes."""
    if not re.search(rf"{_NOUN}|expect|estimat|range", sentence, re.I):
        return None
    if _REVISED.search(sentence) and (m := _OLD_TO_NEW.search(sentence)):
        old, new = _value(_VALUE.match(m[1])), _value(_VALUE.match(m[2]))
    elif _REVISED.search(sentence) and (m := _NEW_FROM_OLD.search(sentence)) or (
            m := _FROM_PREVIOUS.search(sentence)):
        new, old = _value(_VALUE.match(m[1])), _value(_VALUE.match(m[2]))
    elif p := _PRIOR.search(sentence):
        before, after = _figures(sentence[: p.start()]), _figures(sentence[p.end():])
        if not before or not after:
            return None
        new, old = _value(before[-1]), _value(after[0])
    else:
        return None
    return _compare(new, old)


def _compare(new: tuple | None, old: tuple | None) -> str | None:
    if not new or not old or new[2] != old[2] or new[:2] == old[:2]:
        return None
    if new[0] >= old[0] and new[1] >= old[1]:
        return "raised"
    if new[0] <= old[0] and new[1] <= old[1]:
        return "lowered"
    return None  # one end up, the other down: only narrowed or widened


def _flip(way: str | None) -> str | None:
    return {"raised": "lowered", "lowered": "raised"}.get(way or "")


def _by_words(sentence: str) -> set[str]:
    found = set()
    for way, patterns in _WORDS.items():
        for pat in patterns:
            for m in pat.finditer(sentence):
                before, after = sentence[max(0, m.start() - 60): m.start()], sentence[m.end():]
                about = re.match(r"\s*(?:range\s)?(?:for|of|on)\s[^.;|]{0,60}", after)  # guidance for <what>
                if not (_NOT_RESULTS.search(before + m[1]) or _OTHER.search(m[1]) or _KEPT.search(before)
                        or _EARLIER.search(after)
                        or about and _NOT_RESULTS.search(about[0]) and not _RESULTS.search(about[0])):
                    found.add(way)
    return found


def _sentences(text: str) -> list[str]:
    return [t.strip() for t in RE_SENTENCE.split(text) if t.strip()]


_OLD_COLUMN = re.compile(r"\b(?:prior|previous(?:ly)?|original|initial)\b(?![\s-]+(?:year|quarter|period))",
                         re.I)
# Rows that are costs, or say little about results.
_OTHER_ROW = re.compile(r"research|r&d|marketing|administrative|other (?:income|expense)|square f|d&a|tax|"
                        r"net cash|stores?\b|currency|weighted|shares", re.I)
_YEAR = re.compile(r"\b(?:19|20|fy ?)\d\d\b", re.I)
_NEW_COLUMN = re.compile(r"\b(?:current|updated|revised|new|guidance|outlook)\b", re.I)
_NOT_A_COLUMN = re.compile(r"\b(?:change|adjustment|actual|midpoint|impact|vs|versus|quarter|q[1-4]|ytd)\b",
                           re.I)
_CELL_FROM = re.compile(r"\b(?:previously|prior|(?:revised|raised|lowered|increased|decreased) from)\b", re.I)


def _cell(text: str) -> tuple[float, float, str] | None:
    found = _figures(re.sub(r"(?<=[a-z])-(?=\d)", " ", text, flags=re.I))  # "High-12%" is not minus 12
    v = _value(found[0]) if found else None
    if v and v[0] >= 0 and re.search(r"\b(?:down|declin\w+|decreas\w+|loss)\b", text, re.I):
        return -v[1], -v[0], v[2]  # "Down 8% to 9%"
    return v


def _by_tables(text: str) -> set[str]:
    """Which ways the rows of a "prior guidance | updated guidance" table moved."""
    ways: set[str] = set()
    columns: tuple[int, int, int] | None = None  # old column, new column, header length
    for line in text.split("\n"):
        if "|" not in line:
            if len(line) > 80:
                columns = None
            continue
        cells = [c.strip() for c in line.split("|")]
        titles = [(i, c) for i, c in enumerate(cells) if len(c) < 80 and not _figures(_YEAR.sub("", c))]
        old = [i for i, c in titles if _OLD_COLUMN.search(c)]
        new = [i for i, c in titles if _NEW_COLUMN.search(c) and i not in old and not _NOT_A_COLUMN.search(c)]
        if len(old) == 1 and new:
            columns = old[0], min(new, key=lambda i: abs(i - old[0])), len(cells)
            continue
        label = cells[0]
        if _NOT_RESULTS.search(label) or _OTHER_ROW.search(label) or _WORSE_IF_HIGHER.search(label):
            continue
        way = None
        if at := next((i for i, c in enumerate(cells) if i > 1 and _CELL_FROM.search(c)), None):
            way = _compare(_cell(cells[at - 1]), _cell(cells[at]))
        elif columns and len(cells) - columns[2] in (0, 1):
            shift = len(cells) - columns[2]  # the header often leaves out the cell above the row names
            way = _compare(_cell(cells[columns[1] + shift]), _cell(cells[columns[0] + shift]))
        if way:
            ways.add(_flip(way) if re.search(r"\bloss(?:es)?\b", label, re.I) and "(" not in line else way)
    return ways


def _against(text: str, way: str) -> bool:
    """Does anything in the release move a forecast of results the other way? Looser than the evidence
    for an alert, because a false alarm here only costs a "not sure"."""
    other = _flip(way)
    if other in _by_tables(text):
        return True
    for sentence in _sentences(text):
        if len(sentence) > MAX_SENTENCE or _SKIP.search(sentence) or _WRITE_DOWN.search(sentence):
            continue
        if other in _by_words(sentence) and not _NOT_RESULTS.search(sentence[:40]):
            return True
        if not (_NOT_RESULTS.search(sentence) or _WORSE_IF_HIGHER.search(sentence)):
            moved = _by_numbers(sentence)
            shrinks = re.search(r"\b(?:loss(?:es)?|declin\w+)\b", sentence, re.I) and "(" not in sentence
            if (_flip(moved) if shrinks else moved) == other:
                return True
    return False


def clear_direction(text: str, passage: str | None = None) -> tuple[str | None, str]:
    """("raised" or "lowered", the sentence that says so), or (None, "") when the wording is unclear.
    The sentence comes from the passage; the whole release is searched for anything against it."""
    cut = RE_SAFE_HARBOR.search(text)
    body = text[: cut.start()] if cut and cut.start() > 2000 else text
    everything = _sentences(text)
    seen: dict[str, str] = {}
    for sentence in _sentences(text if passage is None else passage):
        if len(sentence) > MAX_SENTENCE or RE_BOILERPLATE.search(sentence) or _SKIP.search(sentence):
            continue
        if _NOT_RESULTS.search(sentence) and not _RESULTS.search(sentence):
            continue
        at = everything.index(sentence) if sentence in everything else None
        around = " ".join(everything[max(0, at - 2): at + 3]) if at is not None else ""
        ways = _by_words(sentence)
        if re.search(r"\boutlook\b", sentence, re.I) and _WRITE_DOWN.search(around):
            ways = set()  # the reason for a write-down, not a change to guidance
        # Early results for a quarter already over are compared with its forecast; that is not a new forecast.
        early = at is not None and _EARLY.search(" ".join(everything[max(0, at - 5): at + 1]))
        if not (_NOT_RESULTS.search(sentence) or _SHRINK.search(sentence) or early):
            ways |= {_by_numbers(sentence)} - {None}
        for way in ways:
            if way not in seen or len(sentence) < len(seen[way]):
                seen[way] = sentence
    if len(seen) != 1:
        return None, ""
    way, quote = next(iter(seen.items()))
    return (None, "") if _against(body, way) else (way, quote)


def alert(conn: psycopg.Connection, text: str, *, backend: Backend | None = None) -> Signal:
    """What an alert may say about a release: raised or lowered with its quote, or not_sure.

    The wording is checked first because it is quick; the model is asked only when the wording is clear,
    and has to agree."""
    passage = find_passage(text)
    way, quote = clear_direction(text, passage)
    if not way:
        return Signal(NOT_SURE, "", "", "unclear_wording", passage)
    model = extract(conn, text, backend=backend)
    if model.value != way:
        return Signal(NOT_SURE, model.model_value, "", "model_disagrees", passage, model.cached)
    return Signal(way, model.model_value, quote, "exact", passage, model.cached)


def save_alert(conn: psycopg.Connection, document_id: int, raw: bytes, *,
               backend: Backend | None = None) -> str:
    """Label one release and store the result. Returns the label."""
    b = backend or default_backend()
    s = alert(conn, html_to_text(raw), backend=b)
    conn.execute(
        """INSERT INTO signals (document_id, kind, extractor, value, model_value, quote, quote_check,
                                published_at)
           SELECT id, %s, %s, %s, %s, %s, %s, published_at FROM documents WHERE id = %s
           ON CONFLICT DO NOTHING""",
        (KIND, extractor(b), s.value, s.model_value or None, s.quote or None, s.quote_check, document_id))
    return s.value


def extractor(backend: Backend) -> str:
    return f"{VERSION}/{backend.model}"


def label_filings(conn: psycopg.Connection, *, backend: Backend | None = None) -> int:
    """Label releases the watcher has stored and that have no live label yet, newest first."""
    b = backend or default_backend()
    n = 0
    while row := conn.execute(
        """SELECT d.id, d.raw_path, f.company FROM filings f JOIN documents d USING (accession_no)
           WHERE f.status = 'done' AND NOT EXISTS (SELECT 1 FROM signals s WHERE s.document_id = d.id
                                                   AND s.kind = %s AND s.extractor = %s)
           ORDER BY f.accepted_at DESC LIMIT 1""", (KIND, extractor(b))).fetchone():
        label = save_alert(conn, row[0], (settings.data_dir / row[1]).read_bytes(), backend=b)
        log.info("%s: %s", row[2], label)
        n += 1
    return n


def label_board(conn: psycopg.Connection, day: date, *, backend: Backend | None = None) -> int:
    """Label what the board shows besides live filings: every release from one past US day (the replay), and
    the last 8 releases of each company on the board (its page). Skips what already has a label."""
    b = backend or default_backend()
    return _label_all(conn, conn.execute(
        """WITH releases AS (
             SELECT id, company_id, raw_path, published_at,
                    (published_at AT TIME ZONE 'America/New_York')::date = %(day)s AS replay,
                    row_number() OVER (PARTITION BY company_id ORDER BY published_at DESC) AS age
             FROM documents WHERE form = '8-K' AND doc_kind = 'ex99_1'),
           shown AS (
             SELECT company_id FROM releases WHERE replay
             UNION SELECT d.company_id FROM filings f JOIN documents d USING (accession_no))
           SELECT id, raw_path FROM releases r
           WHERE (replay OR (age <= 8 AND company_id IN (SELECT company_id FROM shown)))
             AND NOT EXISTS (SELECT 1 FROM signals s WHERE s.document_id = r.id AND s.kind = %(kind)s
                             AND s.extractor = %(extractor)s)
           ORDER BY replay DESC, published_at DESC""",
        {"day": day, "kind": KIND, "extractor": extractor(b)}).fetchall(), b)


def label_since(conn: psycopg.Connection, since: date, ciks: list[str], *,
                backend: Backend | None = None) -> int:
    """Label every release these companies filed since a day, newest first: the terminal's history."""
    b = backend or default_backend()
    return _label_all(conn, conn.execute(
        """SELECT d.id, d.raw_path FROM documents d JOIN companies c ON c.id = d.company_id
           WHERE d.form = '8-K' AND d.doc_kind = 'ex99_1' AND d.published_at >= %s AND c.cik = ANY(%s)
             AND NOT EXISTS (SELECT 1 FROM signals s WHERE s.document_id = d.id AND s.kind = %s
                             AND s.extractor = %s)
           ORDER BY d.published_at DESC""", (since, ciks, KIND, extractor(b))).fetchall(), b)


def _label_all(conn: psycopg.Connection, rows: list[tuple[int, str]], b: Backend) -> int:
    for n, (doc_id, raw_path) in enumerate(rows, 1):
        save_alert(conn, doc_id, (settings.data_dir / raw_path).read_bytes(), backend=b)
        if n % 25 == 0:
            log.info("%d/%d releases", n, len(rows))
    return len(rows)
