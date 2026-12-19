"""The grading sheet contract, shared with the Go grading page through tests/fixtures/grading/:

ungraded.csv  what notebook 03 exports (this test pins it)
graded.csv    what the Go page writes after grading ungraded.csv (ingest/cmd/api pins it)
"""

from pathlib import Path

import pandas as pd
import pytest

from signaldesk.grading import summary, with_grade_columns

FIX = Path(__file__).parent / "fixtures" / "grading"


def test_export_matches_the_sheet_the_go_page_reads():
    answers = pd.DataFrame([
        {"id": "ho-01", "status": "answered", "answer": 'Net sales were $478,834M ("record").',
         "quotes": "2026 | 2025\nTotal | $478,834"},
        {"id": "ho-02", "status": "answered", "answer": "Tariffs are a risk.", "quotes": "tariffs"},
        {"id": "cna-01", "status": "refused_by_model", "answer": "Not in the filings.", "quotes": ""},
    ])
    assert with_grade_columns(answers).to_csv(index=False) == (FIX / "ungraded.csv").read_text()


def test_summary_reads_what_the_go_page_wrote():
    s = summary(FIX / "graded.csv")
    assert (s["faithful"]["mean"], s["faithful"]["n"]) == (0.5, 2)  # na excluded
    assert (s["correct"]["mean"], s["correct"]["n"], s["correct"]["rows"]) == (1.0, 2, 3)  # one ungraded


def test_summary_rejects_values_the_page_never_writes(tmp_path):
    p = tmp_path / "g.csv"
    p.write_text("id,faithful,correct\nho-01,yes,1\n")
    with pytest.raises(ValueError, match="faithful"):
        summary(p)
    p.write_text("id,answer\nho-01,x\n")
    with pytest.raises(ValueError, match="re-export"):
        summary(p)
