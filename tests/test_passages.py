from signaldesk.passages import heading, split_lines


def test_heading_is_the_nearest_title_above():
    before = ("cut off tail\n\nCONSUMER & COMMUNITY BANKING (CCB)\n\nNet income was up.\n\n"
              "Table of Contents\n\n41\n\n(in millions)\n\nRevenue | 5 | 4\n\n")
    assert heading(before) == "CONSUMER & COMMUNITY BANKING (CCB)"
    assert heading("") == ""


def test_lines_are_sentences_and_named_table_rows():
    text = "Sales rose. Costs fell.\n\nTotal | $5 | $4\nOther | 1 | 2"
    lines = split_lines(text, 100, {"125": "Total - 2026: $5; 2025: $4"})
    assert [x.shown for x in lines] == [
        "Sales rose.", "Costs fell.", "Total - 2026: $5; 2025: $4", "Other | 1 | 2"]
    assert all(x.quote in text for x in lines)


def test_units_are_the_last_scale_named():
    from signaldesk.passages import units

    assert units("(Dollars in thousands)\n1 | 2\n(In millions, except ratios)\n3 | 4") == "in millions"
    assert units("(In millions, except shares, which are reflected in thousands)\n1 | 2") == "in millions"
    assert units("(MILLIONS) | 2026\n1 | 2") == units("(Millions of dollars)") == "in millions"
    assert units("Sales rose.") == ""
