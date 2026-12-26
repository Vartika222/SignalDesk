"""Quote verifier. Hand-written on purpose: this is the part that must be trusted, so it is not a model.

A claim passes if its quote appears in the passage it cites:
- exact:      byte-for-byte substring
- normalized: equal after collapsing whitespace and unifying curly quotes and dashes (case kept)
Anything else fails, including a real quote attributed to the wrong passage.

This proves the quote exists, not that it supports the claim. Faithfulness is graded separately.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from signaldesk.evaluation import normalize

MIN_QUOTE_CHARS = 12  # "Revenue" alone proves nothing


@dataclass
class ClaimCheck:
    text: str
    passage_id: str
    quote: str
    result: str  # exact | normalized | fail_* (why it was dropped)

    @property
    def ok(self) -> bool:
        return self.result in ("exact", "normalized")


def check_quote(quote: str, passage: str | None) -> str:
    if passage is None:
        return "fail_missing_passage"
    if len(normalize(quote)) < MIN_QUOTE_CHARS:
        return "fail_too_short"
    if quote in passage:
        return "exact"
    if normalize(quote) in normalize(passage):
        return "normalized"
    return "fail_not_found"


def verify_claims(claims: list[dict], passages: dict[str, str]) -> list[ClaimCheck]:
    return [
        ClaimCheck(c.get("text", ""), c.get("passage_id", ""), c.get("quote", ""),
                   check_quote(c.get("quote", ""), passages.get(c.get("passage_id", ""))))
        for c in claims
    ]


RE_NUMBER = re.compile(r"\d[\d,]*(?:\.\d+)?(?:\s?%| percent)?")


_MONTH = "January|February|March|April|May|June|July|August|September|October|November|December"
RE_DATE = re.compile(rf"\b(?:{_MONTH})\s+\d{{1,2}}\b|\b20\d\d\b|\bFY\d\d\b")
RE_YEAR = re.compile(r"\b20\d\d\b")
RE_NAME = re.compile(r"\b(?:10-[KQ]|8-K|Q[1-4])\b")  # digits that are part of a name, not a figure


def figures_supported(says: str, source: str, about: str = "") -> bool:
    """Is every figure in `says` also in `source`? $20.7 billion matches 20,712 (in millions): the same number
    at another scale, rounded to the digits shown. A year may instead come from `about`, which is what is
    known of the filing; the day of a date is not checked."""
    def number(text: str) -> str:
        return text.removesuffix("percent").rstrip("% ").replace(",", "")

    have = [float(number(x)) for x in RE_NUMBER.findall(source)]

    def found(text: str) -> bool:
        digits = number(text)
        value, half = float(digits), 0.5 * 10.0 ** -len(digits.partition(".")[2])  # half the last digit shown
        # Whole numbers must match exactly at their own scale: a year or a count is never "about right".
        same = any(h == value or ("." in digits and abs(h - value) <= half) for h in have)
        return same or digits == text.replace(",", "") and any(  # a percentage has no other scale
            h * scale >= 1 and abs(h * scale - value) <= half for h in have for scale in (1e-3, 1e3, 1e-6, 1e6))

    if any(y not in source and y not in about for y in RE_YEAR.findall(says)):
        return False
    return all(found(x) for x in RE_NUMBER.findall(RE_NAME.sub("", RE_DATE.sub("", says))))
