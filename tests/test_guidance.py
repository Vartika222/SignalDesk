from signaldesk.guidance import find_passage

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
    assert p.startswith("Fiscal 2025 Outlook") and "raises full-year revenue" in p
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
