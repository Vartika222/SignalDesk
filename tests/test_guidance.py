from signaldesk.guidance import _letters, find_passage

RELEASE = """Acme reports second quarter results

Revenue grew 8% to $540 million. We expect strong demand to continue, said the CEO.

Dividend
The board declared a quarterly dividend of $0.20.

Fiscal 2025 Outlook
Acme raises full-year revenue guidance to $2.1 billion to $2.2 billion.

Forward-Looking Statements
This release contains forward-looking statements. Acme expects many things."""


def test_prefers_the_outlook_section():
    p = find_passage(RELEASE)
    assert "Fiscal 2025 Outlook" in p and "raises full-year revenue" in p
    assert "forward-looking" not in p and "dividend" not in p.lower()


def test_falls_back_to_forecast_paragraphs_without_boilerplate():
    text = RELEASE.replace("Fiscal 2025 Outlook\n", "")
    p = find_passage(text)
    assert "We expect strong demand" in p and "raises full-year revenue" in p
    assert "Acme expects many things" not in p  # after the forward-looking-statements heading
    assert "dividend" not in p.lower()


def test_no_forecast_words_means_no_passage():
    assert find_passage("Acme reports results\n\nRevenue was $540 million.") == ""


def test_passage_is_capped():
    text = "\n\n".join(f"We expect item {i} to grow." + " filler" * 40 for i in range(200))
    assert 0 < len(find_passage(text, limit=1000)) <= 1000


def test_a_headline_outside_the_outlook_section_is_included():
    p = find_passage("Acme Reports Results and Increases 2025 Guidance\n\n" + RELEASE)
    assert p.startswith("Acme Reports Results and Increases 2025 Guidance") and "2025 Outlook" in p


def test_loose_quote_match_ignores_formatting_but_not_numbers():
    text = _letters("• Reaffirms 2024 guidance of greater than $19.00 * per share")
    assert _letters("reaffirms 2024 guidance of greater than $19.00 per share") in text
    assert _letters("guidance of greater than $1900 per share") not in text
    assert _letters("guidance of greater than $18.00 per share") not in text
