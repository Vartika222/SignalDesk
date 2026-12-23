"""Is the wording clear enough to publish "raised" or "lowered"?

The model's label alone is not. A label goes out only when the release itself says the same thing in one
of two ways, and nothing in the passage says the opposite:
- in words:   "raises full-year revenue guidance", "our outlook has been lowered"
- in numbers: "now expects EPS of $2.40 to $2.60, compared to its previous guidance of $2.10 to $2.30"
Everything else is "not_sure". No model is involved here: this is the part that must be trusted.

Built on 2019-2025 releases only. The live accuracy test uses 2026 releases.
"""

from __future__ import annotations

import logging
import re

import psycopg

from signaldesk.config import settings
from signaldesk.guidance import KIND, RE_BOILERPLATE, RE_SENTENCE, Signal, extract, find_passage
from signaldesk.llm import Backend, default_backend
from signaldesk.parse import html_to_text

log = logging.getLogger(__name__)

NOT_SURE = "not_sure"
VERSION = "live-v1"  # frozen before any 2026 result was read; change it with any change to the rule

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
    r"\b(capex|capital|expen(?:se|ses|ditures?)|costs?|spending|debt|leverage|tax|interest|dividends?|"
    r"repurchases?|buybacks?|share count|shares outstanding|emissions?|synerg\w+|headcount|charges?|savings|"
    r"depreciation|amortization|dispositions?|acquisitions?|oil price|rig count)\b", re.I)
_SKIP = re.compile(
    r"\b(moody|fitch|s&p global|credit rating|ratings?|impairments?|fair value|goodwill|"
    r"previously (?:raised|increased|lowered|reduced))\b", re.I)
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
                    r"(?!\s+(?:year|quarter|period|fiscal))[^.;|\d$]{0,80}", re.I)

_RANGE = rf"{_NUM}{_UNIT}\s?(?:to|-|–|—|and)\s?{_NUM}{_UNIT}"
_REVISED = re.compile(r"\b(?:revis|updat|chang|adjust|narrow|rais|lower|increas|reduc|previous)", re.I)
_OLD_TO_NEW = re.compile(rf"\b(?:from|range of)\s({_RANGE})\sto\s({_RANGE})", re.I)
_NEW_FROM_OLD = re.compile(rf"({_RANGE})[\s,]+from\s({_RANGE})", re.I)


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
    elif _REVISED.search(sentence) and (m := _NEW_FROM_OLD.search(sentence)):
        new, old = _value(_VALUE.match(m[1])), _value(_VALUE.match(m[2]))
    elif p := _PRIOR.search(sentence):
        before, after = _figures(sentence[: p.start()]), _figures(sentence[p.end():])
        if not before or not after:
            return None
        new, old = _value(before[-1]), _value(after[0])
    else:
        return None
    if not new or not old or new[2] != old[2] or new[:2] == old[:2]:
        return None
    if new[0] >= old[0] and new[1] >= old[1]:
        return "raised"
    if new[0] <= old[0] and new[1] <= old[1]:
        return "lowered"
    return None  # one end up, the other down: only narrowed or widened


def _by_words(sentence: str) -> set[str]:
    found = set()
    for way, patterns in _WORDS.items():
        for pat in patterns:
            for m in pat.finditer(sentence):
                before = sentence[max(0, m.start() - 60): m.start()]
                if not (_NOT_RESULTS.search(before + m[1]) or _OTHER.search(m[1]) or _KEPT.search(before)):
                    found.add(way)
    return found


def clear_direction(passage: str) -> tuple[str | None, str]:
    """("raised" or "lowered", the sentence that says so), or (None, "") when the wording is unclear."""
    seen: dict[str, str] = {}
    for sentence in RE_SENTENCE.split(passage):
        sentence = sentence.strip()
        if len(sentence) > MAX_SENTENCE or RE_BOILERPLATE.search(sentence) or _SKIP.search(sentence):
            continue
        ways = _by_words(sentence)
        if not _NOT_RESULTS.search(sentence):
            ways |= {_by_numbers(sentence)} - {None}
        for way in ways:
            if way not in seen or len(sentence) < len(seen[way]):
                seen[way] = sentence
    if len(seen) != 1:
        return None, ""
    return next(iter(seen.items()))


def alert(conn: psycopg.Connection, text: str, *, backend: Backend | None = None) -> Signal:
    """What an alert may say about a release: raised or lowered with its quote, or not_sure.

    The wording is checked first because it is quick; the model is asked only when the wording is clear,
    and has to agree."""
    passage = find_passage(text)
    way, quote = clear_direction(passage)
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
