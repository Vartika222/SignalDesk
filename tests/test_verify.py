from signaldesk.verify import check_quote, figures_supported, verify_claims

PASSAGE = (
    "Outlook\n• Revenues are expected to decline high-single digits in fiscal 2027.\n"
    "• Tax rate “mid-20” percent."
)


def test_exact_and_normalized():
    assert check_quote("Revenues are expected to decline high-single digits", PASSAGE) == "exact"
    # whitespace and curly-quote differences are forgiven, case is not
    assert check_quote('Tax rate "mid-20"   percent.', PASSAGE) == "normalized"
    assert check_quote("revenues are expected to decline high-single digits", PASSAGE) == "fail_not_found"


def test_fabricated_or_misattributed_quotes_fail():
    assert check_quote("Revenues are expected to grow strongly in fiscal 2027.", PASSAGE) == "fail_not_found"
    assert check_quote("Revenues are expected to decline", None) == "fail_missing_passage"
    assert check_quote("Revenues", PASSAGE) == "fail_too_short"


def test_verify_claims_maps_passage_ids():
    checks = verify_claims(
        [
            {"text": "down", "passage_id": "P1", "quote": "expected to decline high-single digits"},
            {"text": "up", "passage_id": "P2", "quote": "expected to decline high-single digits"},
        ],
        {"P1": PASSAGE, "P2": "unrelated text about something else entirely"},
    )
    assert [c.ok for c in checks] == [True, False]


def test_every_stated_figure_must_be_on_the_line():

    row = "Net sales: Total - 2026: $20,712; 2025: $17,638; Margin: 37.45%"
    assert figures_supported("Sales were $20.7 billion in 2026", row)  # rounded, from millions
    assert figures_supported("Sales were $20,712 million, margin 37.5%", row)
    assert figures_supported("Sales rose.", row)
    assert not figures_supported("Sales were $20.8 billion", row)
    assert not figures_supported("Sales in 2024 were $17,638 million", row)
    assert not figures_supported("Sales rose 21%", row)


def test_dates_may_come_from_the_filing_but_figures_may_not():
    line, about = "Total net revenue was $50.2 billion, up 8%", "September 30 2026"
    assert figures_supported("Revenue was $50.2 billion for the period ending July 31, 2026.", line, about)
    assert figures_supported("Revenue was $50.2 billion in Q3 2026, per the 10-Q.", line, about)
    assert figures_supported("At September 30, 2026 revenue was $50.2 billion.", line, about)
    assert not figures_supported("Revenue was $50.2 billion in 2025.", line, about)
    assert not figures_supported("Revenue rose 30%.", line, about)
