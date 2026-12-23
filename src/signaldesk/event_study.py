"""Event study: how did stocks move after each kind of guidance news? Hand-written on purpose.

For each event (a signal with its published_at), the position opens at the first market open strictly
after published_at (the PRD's tradable rule: never the same bar) and is held h trading days, closing
at the h-th close. The abnormal return is the stock's return minus the market's over the same window.
Buckets with fewer than MIN_N events report "insufficient n" instead of a number.

Confidence intervals resample whole calendar months, not single events: releases cluster in earnings
season, so events in the same month share market conditions and are not independent.

Prices are split- and dividend-adjusted opens and closes, one row per company (CIK) per trading day.
The trading calendar is the market series' own dates, so holidays come for free.
"""

from __future__ import annotations

from datetime import date, datetime, time
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import psycopg

NY = ZoneInfo("America/New_York")
OPEN = time(9, 30)
HORIZONS = (1, 5, 20)
MIN_N = 30


def load(conn: psycopg.Connection, extractor: str, document_ids: list[int],
         market: str = "SPY") -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """(events, prices, market) for the signals this extractor gave these documents."""
    events = pd.DataFrame(conn.execute(
        """SELECT s.document_id, c.cik, c.ticker, s.published_at, s.value
           FROM signals s JOIN documents d ON d.id = s.document_id JOIN companies c ON c.id = d.company_id
           WHERE s.kind = 'guidance_direction' AND s.extractor = %s AND s.document_id = ANY(%s)
           ORDER BY s.published_at, s.document_id""", (extractor, document_ids)).fetchall(),
        columns=["document_id", "cik", "ticker", "published_at", "value"])
    px = pd.DataFrame(conn.execute(
        """SELECT series, day, adj_open, adj_close FROM prices
           WHERE series = ANY(%s) AND adj_open > 0 AND adj_close > 0""",
        ([*events.cik.unique(), market],)).fetchall(), columns=["cik", "day", "adj_open", "adj_close"])
    return events, px[px.cik != market], px[px.cik == market].drop(columns="cik")


def entry_day(published_at: datetime, calendar: np.ndarray) -> date | None:
    """First trading day whose 09:30 New York open is strictly after published_at (tz-aware).
    calendar: sorted numpy array of trading dates. None if the event is after the last day."""
    local = published_at.astimezone(NY)
    first = local.date() if local.time() < OPEN else local.date() + pd.Timedelta(days=1)
    i = np.searchsorted(calendar, np.datetime64(first, "D"))
    return None if i >= len(calendar) else pd.Timestamp(calendar[i]).date()


def event_returns(events: pd.DataFrame, prices: pd.DataFrame, market: pd.DataFrame,
                  horizons: tuple[int, ...] = HORIZONS) -> pd.DataFrame:
    """events: cik, published_at (tz-aware), value. prices: cik, day, adj_open, adj_close.
    market: day, adj_open, adj_close. Adds entry, and ret_h / mkt_h / abn_h for each horizon h (NaN
    when the stock has no price on a needed day: no fill-forward, so a gap never invents a return)."""
    m = market.sort_values("day").reset_index(drop=True)
    cal = m.day.to_numpy(dtype="datetime64[D]")
    pos = {d: i for i, d in enumerate(cal)}
    px = {(c, np.datetime64(pd.Timestamp(d).date(), "D")): (o, cl)
          for c, d, o, cl in prices[["cik", "day", "adj_open", "adj_close"]].itertuples(index=False)}
    rows = []
    for e in events.itertuples(index=False):
        d = entry_day(e.published_at, cal)
        row = {"entry": d}
        i = pos.get(np.datetime64(d, "D")) if d else None
        for h in horizons:
            r = mk = np.nan
            if i is not None and i + h - 1 < len(cal):
                d0, d1 = cal[i], cal[i + h - 1]
                mk = m.adj_close[i + h - 1] / m.adj_open[i] - 1
                # shortcut: a stock delisted inside the window gets no return (its delisting return is
                # dropped, which flatters bad news); add delisting returns if the price source has them.
                if (e.cik, d0) in px and (e.cik, d1) in px:
                    r = px[(e.cik, d1)][1] / px[(e.cik, d0)][0] - 1
            row |= {f"ret_{h}": r, f"mkt_{h}": mk, f"abn_{h}": r - mk}
        rows.append(row)
    return pd.concat([events.reset_index(drop=True), pd.DataFrame(rows)], axis=1)


def month_ci(values: pd.Series, months: pd.Series, n_boot: int = 2000, alpha: float = 0.05,
             seed: int = 0) -> tuple[float, float, float]:
    """Mean and bootstrap CI, drawing whole months with replacement."""
    g = values.groupby(months.to_numpy()).agg(["sum", "count"])
    pick = np.random.default_rng(seed).integers(len(g), size=(n_boot, len(g)))
    means = g["sum"].to_numpy()[pick].sum(axis=1) / g["count"].to_numpy()[pick].sum(axis=1)
    return float(values.mean()), float(np.quantile(means, alpha / 2)), float(np.quantile(means, 1 - alpha / 2))


def summarize(er: pd.DataFrame, horizons: tuple[int, ...] = HORIZONS, min_n: int = MIN_N) -> pd.DataFrame:
    """One row per (value, horizon): n, how many months the events fall in, mean abnormal return
    with a 95% CI, or 'insufficient n' when fewer than min_n events have a return."""
    out = []
    for value, g in er.groupby("value"):
        for h in horizons:
            a = g[f"abn_{h}"].dropna()
            months = pd.to_datetime(g.entry[a.index]).dt.to_period("M")
            row = {"value": value, "horizon": h, "n": len(a), "months": months.nunique()}
            if len(a) < min_n:
                out.append(row | {"mean": np.nan, "lo": np.nan,
                            "hi": np.nan, "note": "insufficient n"})
                continue
            mean, lo, hi = month_ci(a, months)
            out.append(row | {"mean": mean, "lo": lo, "hi": hi, "note": ""})
    return pd.DataFrame(out)
