from datetime import date

from signaldesk.prices import plan, same_company, tiingo_symbol

UNIVERSE = """ticker,name,start,end,cik,match
AAPL,Apple Inc.,2019-01-01,2025-12-31,0000320193,table
TWTR,Twitter,2019-01-01,2022-11-07,0001418091,edgar:15 releases
BRK.B,Berkshire Hathaway,2019-01-01,2025-12-31,0001067983,table
PCG,Pacific Gas & Electric Company,2019-01-01,2019-01-17,0001004980,table
PCG,PG&E,2022-10-03,2025-12-31,0001004980,table
FRC,First Republic Bank,2019-01-02,2023-05-03,,files with the FDIC
"""


def test_plan_orders_market_then_leavers_and_pads_windows(tmp_path):
    p = tmp_path / "u.csv"
    p.write_text(UNIVERSE)
    jobs = plan(p)
    assert [j.symbol for j in jobs] == ["SPY", "TWTR", "AAPL", "BRK-B", "PCG"]
    twtr = jobs[1]
    assert twtr.check_name and twtr.name == "Twitter"
    assert twtr.start == date(2018, 12, 2) and twtr.end == date(2022, 12, 17)
    pcg = jobs[-1]
    assert not pcg.check_name and pcg.start == date(2018, 12, 2), "one job spans both stays"


def test_plan_uses_the_symbol_and_name_tiingo_has(tmp_path):
    p = tmp_path / "u.csv"
    p.write_text(UNIVERSE + "GPS,Gap,2019-01-01,2022-02-02,0000039911,table\n")
    gap = next(j for j in plan(p) if j.series == "0000039911")
    assert (gap.symbol, gap.name, gap.check_name) == ("GAP", "Gap", True)


def test_names_and_symbols():
    assert tiingo_symbol("BRK.B") == "BRK-B"
    assert same_company("Twitter", "TWITTER INC")
    assert same_company("Discovery, Inc.", "Discovery Inc - Class A")
    assert not same_company("Twitter", "Twilio Inc")
