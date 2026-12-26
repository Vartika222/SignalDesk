"""The hand-grading sheet (reports/03_answers_for_grading.csv) and what it means.

Notebook 03 exports one row per held-out answer, with empty grade columns. The Go grading page
(ingest/cmd/api) is the only writer of grades. This module is the only reader.

Grade cells:
  faithful  "1" every claim is backed by its quote · "0" not · "na" no claims to check (a refusal)
  correct   "1" matches the reference (a refusal on a can't-answer question is correct) · "0" not
  ""        not graded yet
"""

from __future__ import annotations

import re
from pathlib import Path

import pandas as pd
import psycopg

from signaldesk.evaluation import bootstrap_ci, load_questions
from signaldesk.verify import verify_claims

# How prompts looked when the first set was graded (13 Nov 2026).
RE_PASSAGE = re.compile(r'<passage id="(P\d+)"[^>]*>\n(.*?)\n</passage>', re.S)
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


def graded_answers(conn: psycopg.Connection, sheet: str | Path, questions: str | Path) -> list[dict]:
    """Every graded answer with its quotes, sources and hand grade, for the public demo.

    Built from the stored model calls, so it shows what was graded: the passages the model was given then and
    the reply it wrote. Raises if a graded answer has no stored call."""
    graded = pd.read_csv(sheet, dtype=str, keep_default_na=False).set_index("id")
    out = []
    for q in load_questions(questions):
        row = graded.loc[q.id]
        calls = conn.execute(
            """SELECT request->'messages'->0->>'content', response FROM llm_calls
               WHERE purpose = 'answer' AND model = %s
                 AND position(%s IN request->'messages'->0->>'content') > 0 ORDER BY created_at""",
            (row["model"], f": {q.text}\n\n")).fetchall()
        # A question asked again later has more than one call: take the one whose quotes were graded.
        call = next((c for c in calls
                     if " || ".join(x.get("quote", "") for x in c[1].get("claims", [])) == row["quotes"]), None)
        if call is None:
            raise RuntimeError(f"{q.id}: no stored model call matches the graded answer")
        passages = dict(RE_PASSAGE.findall(call[0]))
        checks = verify_claims(call[1].get("claims", []), passages)
        if sum(c.ok for c in checks) != int(row["n_verified"]):
            raise RuntimeError(f"{q.id}: the quote check no longer gives the graded result")
        claims = []
        for c in checks:
            source = conn.execute(
                """SELECT d.form, d.published_at, d.source_url
                   FROM chunks k JOIN documents d ON d.id = k.document_id
                   WHERE k.text = %s LIMIT 1""", (passages.get(c.passage_id, ""),)).fetchone()
            claim = {"quote": c.quote, "found": c.ok}
            if source:
                claim |= {"form": source[0], "published_at": source[1].isoformat(), "url": source[2]}
            claims.append(claim)
        out.append({
            "id": q.id, "ticker": q.ticker, "question": q.text, "answer": row["answer"],
            "answered": row["status"] == "answered", "correct": row["correct"] == "1",
            "reference": q.gold_answer or " … ".join(g.quote for g in q.gold), "claims": claims,
        })
    return out
