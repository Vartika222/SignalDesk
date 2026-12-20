import pandas as pd
import pytest

from signaldesk import universe
from signaldesk.universe import match_ciks, membership, norm


def _changes(*rows):
    return pd.DataFrame(rows, columns=["date", "add_t", "add_n", "rem_t", "rem_n"]).assign(
        date=lambda d: pd.to_datetime(d.date))


CURRENT = pd.DataFrame({"ticker": ["AAA", "NEW", "BACK"], "name": ["Aaa", "New Co", "Back Co"],
                        "cik": ["1", "2", "3"]})


def test_membership_undoes_changes_and_keeps_leavers():
    ch = _changes(
        ("2020-03-02", "NEW", "New Co", "OLD", "Old Co"),        # OLD left, NEW joined
        ("2020-06-01", None, None, "BACK", "Back Co"),          # BACK left...
        ("2022-01-03", "BACK", "Back Co", None, None),          # ...and came back
        ("2027-01-04", "LATER", "Later Co", "AAA", "Aaa"),      # after the window: ignored
    )
    cur = pd.concat([CURRENT, pd.DataFrame({"ticker": ["LATER"], "name": ["Later Co"], "cik": ["9"]})])
    cur = cur[cur.ticker != "AAA"]
    m = membership(cur, ch, "2019-01-01", "2025-12-31")
    got = {(r.ticker, str(r.start.date()), str(r.end.date())) for r in m.itertuples()}
    assert got == {
        ("AAA", "2019-01-01", "2025-12-31"),
        ("OLD", "2019-01-01", "2020-03-01"),
        ("NEW", "2020-03-02", "2025-12-31"),
        ("BACK", "2019-01-01", "2020-05-31"),
        ("BACK", "2022-01-03", "2025-12-31"),
    }
    assert m.set_index("ticker").loc["OLD", "name"] == "Old Co"


def test_membership_refuses_unknown_rename():
    ch = _changes(("2021-01-04", "RENAMED", "Renamed Co", None, None))
    with pytest.raises(ValueError, match="RENAMES"):
        membership(CURRENT, ch, "2019-01-01", "2025-12-31")


def test_norm_matches_edgar_names():
    assert norm("The Walt Disney Company") == norm("WALT DISNEY CO/DE/") == "WALT DISNEY"
    assert norm("Under Armour (Class A)") == "UNDER ARMOUR"
    assert norm("Procter & Gamble") == "PROCTER AND GAMBLE"


def test_match_picks_cik_with_releases_in_the_stay(monkeypatch):
    monkeypatch.setattr(universe, "OVERRIDES", {})
    members = pd.DataFrame({"ticker": ["AAA", "GONE"], "name": ["Aaa", "Gone Inc"],
                            "start": pd.to_datetime(["2019-01-01", "2019-01-01"]),
                            "end": pd.to_datetime(["2025-12-31", "2020-12-31"])})
    dates = {"10": [pd.Timestamp("2015-02-01")],                               # old namesake
             "11": [pd.Timestamp("2019-05-01"), pd.Timestamp("2020-05-01")]}  # the real one
    out = match_ciks(members, CURRENT, {"GONE": "10"}, {"GONE": {"11"}},
                     lambda c, since: dates[c])
    assert list(out.cik) == ["1", "11"]
    assert out.match.iloc[1] == "edgar:2 releases"
