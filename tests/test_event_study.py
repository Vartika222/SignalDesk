from datetime import UTC, date, datetime

import numpy as np
import pandas as pd
import pytest

from signaldesk.event_study import entry_day, event_returns, month_ci, summarize

# Mon 2024-07-01 .. Mon 2024-07-08; Thu 07-04 is a holiday (absent from the market series).
DAYS = pd.to_datetime(["2024-07-01", "2024-07-02", "2024-07-03", "2024-07-05", "2024-07-08"])
CAL = DAYS.to_numpy(dtype="datetime64[D]")


def et(s):  # a New York wall-clock time as a UTC datetime (EDT is UTC-4 in July)
    return datetime.fromisoformat(s).replace(tzinfo=UTC) + pd.Timedelta(hours=4)


@pytest.mark.parametrize("published, entry", [
    ("2024-07-01 07:00", date(2024, 7, 1)),   # before the open: same day's open
    ("2024-07-01 09:30", date(2024, 7, 2)),   # at the open is not strictly after it
    ("2024-07-01 16:05", date(2024, 7, 2)),   # after the close: next open
    ("2024-07-03 17:00", date(2024, 7, 5)),   # skips the July 4 holiday
    ("2024-07-06 12:00", date(2024, 7, 8)),   # weekend: Monday
    ("2024-07-08 10:00", None),               # after the last day we have
])
def test_entry_is_first_open_strictly_after_publication(published, entry):
    assert entry_day(et(published), CAL) == entry


def test_abnormal_return_is_stock_minus_market_from_entry_open():
    market = pd.DataFrame({"day": DAYS, "adj_open": [100, 100, 100, 100, 100],
                           "adj_close": [101, 102, 103, 104, 105]})
    prices = pd.DataFrame({"cik": "1", "day": DAYS, "adj_open": [10, 20, 20, 20, 20],
                           "adj_close": [11, 21, 22, 23, 24]})
    events = pd.DataFrame({"cik": ["1", "2"], "published_at": [et("2024-07-01 16:05")] * 2,
                           "value": ["raised", "raised"]})
    er = event_returns(events, prices, market, horizons=(1, 3))
    a = er.iloc[0]
    assert a.entry == date(2024, 7, 2)
    assert a.ret_1 == pytest.approx(21 / 20 - 1) and a.mkt_1 == pytest.approx(102 / 100 - 1)
    assert a.abn_3 == pytest.approx((23 / 20 - 1) - (104 / 100 - 1))  # 07-02 open -> 07-05 close
    assert np.isnan(er.iloc[1].ret_1), "no prices for this company: no return, not zero"
    assert np.isnan(er.iloc[0].get("abn_5", np.nan))


def test_small_buckets_say_insufficient_n():
    er = pd.DataFrame({"value": ["raised"] * 40 + ["lowered"] * 5, "entry": [date(2024, 7, 2)] * 45,
                       "abn_1": [0.01] * 40 + [-0.05] * 5})
    s = summarize(er, horizons=(1,)).set_index("value")
    assert s.loc["raised", "n"] == 40 and s.loc["raised", "mean"] == pytest.approx(0.01)
    assert s.loc["lowered", "note"] == "insufficient n" and np.isnan(s.loc["lowered", "mean"])


def test_interval_treats_a_month_as_one_draw():
    # 5 months, each with 40 identical events: 200 events carry only 5 months of information.
    months = pd.Series(np.repeat(pd.period_range("2024-01", periods=5, freq="M"), 40))
    values = pd.Series(np.repeat([-0.02, -0.01, 0.0, 0.01, 0.02], 40))
    mean, lo, hi = month_ci(values, months)
    assert mean == pytest.approx(0)
    assert hi - lo > 0.015, "about 1.96 * 0.0141 / sqrt(5) each side; single events would give 0.004 wide"
