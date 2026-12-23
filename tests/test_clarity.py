import pytest

from signaldesk import clarity
from signaldesk.clarity import alert, clear_direction
from signaldesk.guidance import SCHEMA

RAISED = [
    "Raises Full-Year Guidance",
    "2021 outlook raised",
    "LLY's EPS guidance has been increased to the range of $8.18 to $8.38.",
    "It now expects 2022 Adjusted EBITDA to be $5.9 billion to $6.0 billion as compared to the prior"
    " expectation of $5.8 billion to $6.0 billion.",
    "Core EPS outlook of $6.10 to $6.20 from $5.80 to $6.10 previously",
]
LOWERED = [
    "Lowers adjusted earnings per diluted share outlook to a range of $3.02 to $3.64",
    "Full year 2019 sales and EPS guidance lowered",
    "The company has revised its guidance range for 2023 reported earnings per share from $8.85 to $9.25 to"
    " $8.35 to $8.70.",
    "Humana is revising its Adjusted EPS guidance to approximately $20.50 from the previous guidance range of"
    " $21.25 to $21.75.",
]
UNCLEAR = [
    "Reducing full-year 2025 capital expenditure outlook to between $650 and $700 million.",
    "The Company now expects to reduce its debt by more than $15 billion versus its previous"
    " guidance of $8 billion.",
    "Capital spending of $5.7 billion, an increase from the prior forecast due to timing of aircraft payments.",
    "Narrowing guidance range for Adjusted Operating Earnings from $2.30-$2.42 per share to"
    " $2.32-$2.40 per share",
    "The Company expects total revenues of $1,074.2 million, a decrease of 27.0% compared"
    " to the prior year period.",
    "On March 25, 2020, Moody's lowered the Company's outlook from Stable to Negative.",
    "The impairment charge was due to a lowered long-term outlook for sales.",
    "Reiterates its increased 2025 non-GAAP EPS guidance range of $1.75-$1.77",
    "Raises revenue guidance to $5 billion.\n\nLowers full-year EPS guidance to $2.00.",
    "We expect revenue to grow next year.",
]


@pytest.mark.parametrize(("text", "want"), [(t, "raised") for t in RAISED] + [(t, "lowered") for t in LOWERED]
                         + [(t, None) for t in UNCLEAR])
def test_clear_direction(text, want):
    way, quote = clear_direction(text)
    assert way == want
    assert quote in text


def test_an_alert_needs_the_model_and_the_wording_to_agree(monkeypatch):
    calls = []

    def model_says(label):
        def fake(conn, text, *, backend=None):
            calls.append(label)
            return clarity.Signal(label, label, "", "exact", text)
        monkeypatch.setattr(clarity, "extract", fake)

    assert "raised" in SCHEMA["properties"]["label"]["enum"]
    release = "Acme raises full-year revenue guidance to $2.1 billion."
    model_says("raised")
    s = alert(None, release)
    assert (s.value, s.quote) == ("raised", release)
    model_says("issued")
    s = alert(None, release)
    assert (s.value, s.quote, s.model_value) == ("not_sure", "", "issued")
    calls.clear()
    assert alert(None, "We expect revenue guidance to be given next year.").value == "not_sure"
    assert calls == []  # unclear wording never reaches the model
