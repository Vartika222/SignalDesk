"""What the ranker and the answering model see of a passage: which part of the filing it is from, and its
text as separate lines, with table rows written out with their column names.

The filing's own words stay beside every line, so a quote is always the original text."""

from __future__ import annotations

import re
from dataclasses import dataclass

from signaldesk.chunk import RE_SENT

BEFORE = 6000  # how many characters before a passage to look for its heading in
RE_PAGE_FURNITURE = re.compile(
    r"table of contents|form 10-[kq]|^page\b|^\W*\d*\W*$|^\(.*\)$|continued|unaudited|in millions|part i", re.I)


@dataclass(frozen=True)
class Line:
    quote: str  # exactly as in the filing
    shown: str  # the same, or for a table row the row with its column names


STOPWORDS = {
    "a", "about", "an", "and", "are", "as", "at", "by", "did", "do", "does", "for",
    "from", "had", "has", "have", "how", "in", "is", "it", "its", "much", "of", "on",
    "or", "report", "reported", "say", "says", "that", "the", "their", "to", "was", "were", "what",
    "when", "which", "who", "why", "with",
}


def keywords(text: str) -> set[str]:
    """Its words without the common ones, cut to six letters so 'change' and 'changed' match."""
    return {w[:6] for w in re.findall(r"[a-z0-9]+", text.lower()) if w not in STOPWORDS}


def heading(before: str) -> str:
    """The nearest line above a passage that looks like a heading, e.g. 'CONSUMER & COMMUNITY BANKING (CCB)'."""
    for block in reversed(before.split("\n\n")[1:]):  # the first block may be cut off
        s = block.strip()
        if (3 < len(s) <= 90 and "\n" not in s and "|" not in s and s[0].isupper() and s[-1] not in ".;,:"
                and not RE_PAGE_FURNITURE.search(s)):
            return s
    return ""


RE_UNITS = re.compile(r"(?:\(|\bin |^(?=\w+ of dollars))(thousands|millions|billions)\b", re.I)


def units(text: str) -> str:
    """The scale the last table heading gives for its figures, e.g. 'in millions'. The first one on the line
    counts: '(In millions, except shares, which are in thousands)' is in millions."""
    for line in reversed(text.split("\n")):
        cell = line.partition("|")[0].strip()
        if len(cell) < 200 and (m := RE_UNITS.search(cell)):
            return f"in {m[1].lower()}"
    return ""


def split_lines(text: str, start: int, labels: dict[str, str] | None) -> list[Line]:
    """A passage's table rows and sentences. start = the passage's offset in its section."""
    labels, out, pos = labels or {}, [], 0
    for row in text.split("\n"):
        if row.strip():
            if "|" in row:
                out.append(Line(row, labels.get(str(start + pos)) or row))
            else:
                out += [Line(s, s) for s in RE_SENT.split(row) if s.strip()]
        pos += len(row) + 1
    return out
