"""The hand-grading sheet (reports/03_answers_for_grading.csv) and what it means.

Notebook 03 exports one row per held-out answer, with empty grade columns. The Go grading page
(ingest/cmd/api) is the only writer of grades. This module is the only reader.

Grade cells:
  faithful  "1" every claim is backed by its quote · "0" not · "na" no claims to check (a refusal)
  correct   "1" matches the reference (a refusal on a can't-answer question is correct) · "0" not
  ""        not graded yet
"""

from __future__ import annotations

from pathlib import Path

import pandas as pd

from signaldesk.evaluation import bootstrap_ci

GRADE_COLUMNS = ("faithful", "correct")
_VALUES = {"faithful": {"1", "0", "na", ""}, "correct": {"1", "0", ""}}


def with_grade_columns(answers: pd.DataFrame) -> pd.DataFrame:
    """The answers table as an ungraded sheet: every grade column present and empty."""
    return answers.assign(**{c: "" for c in GRADE_COLUMNS if c not in answers})


def summary(path: str | Path) -> dict[str, dict]:
    """Per grade column: mean, 95% bootstrap CI, n graded (na excluded) and rows in the sheet.

    Raises ValueError on a cell outside the allowed values, so a hand edit can't skew the score."""
    df = pd.read_csv(path, dtype=str, keep_default_na=False)
    out = {}
    for col in GRADE_COLUMNS:
        if col not in df:
            raise ValueError(f"{path} has no {col!r} column: re-export it from notebook 03")
        bad = sorted(set(df[col]) - _VALUES[col])
        if bad:
            raise ValueError(f"{col} has values {bad}; allowed: {sorted(_VALUES[col])}")
        vals = [int(v) for v in df[col] if v in ("0", "1")]
        mean, lo, hi = bootstrap_ci(vals)
        out[col] = {"mean": mean, "lo": lo, "hi": hi, "n": len(vals), "rows": len(df)}
    return out
