"""Daily price cache from Tiingo's free tier, sized to its limits.

Free tier (checked 20 Dec 2026): 500 unique symbols a month, 50 requests an hour, internal use only.
The universe has 617 companies plus SPY, so the cache fills over two calendar months. Each request is
logged in price_fetches; the monthly cap is counted from that log, and a stopped run resumes.

Order: SPY first (the market series every return is measured against), then companies that left the
index (the ones a survivor-only source would miss), then current members.
"""

from __future__ import annotations

import json
import logging
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

import pandas as pd
import psycopg

log = logging.getLogger(__name__)

SOURCE = "tiingo"
MONTHLY_SYMBOLS = 500
SECONDS_PER_REQUEST = 75  # 50 an hour is the cap; a little under it
MARKET = "SPY"

# Checked by hand: our ticker -> (Tiingo's symbol, the name Tiingo uses). Either the company trades on
# under a new ticker, or the same company is spelled differently.
TIINGO = {
    "ADS": ("BFH", "Bread Financial"),
    "AIV": ("AIV", "Apartment Investment & Management"),
    "FBHS": ("FBIN", "Fortune Brands"),
    "GPS": ("GAP", "Gap"),
    "TFCFA": ("TFCFA", "TwentyFirst Century Fox"),
}


@dataclass(frozen=True)
class Job:
    symbol: str      # as Tiingo spells it
    series: str      # CIK, or SPY
    start: date
    end: date
    name: str = ""           # our company name, checked against Tiingo's for companies that left
    check_name: bool = False


def tiingo_symbol(ticker: str) -> str:
    return ticker.replace(".", "-")  # BRK.B -> BRK-B


def plan(universe_csv: Path, start: str = "2019-01-01", end: str = "2026-02-15") -> list[Job]:
    """One job per company: its latest ticker, from 30 days before its first stay to 40 days after its
    last (room for a 20-trading-day window after the last event). SPY first, then leavers."""
    u = pd.read_csv(universe_csv, dtype=str, keep_default_na=False)
    u = u[u.cik != ""]
    u["start"], u["end"] = pd.to_datetime(u.start), pd.to_datetime(u.end)
    jobs, last_day = [], u.end.max()
    for cik, g in u.groupby("cik"):
        latest = g.sort_values("end").iloc[-1]
        left = latest.end < last_day
        symbol, name = TIINGO.get(latest.ticker, (tiingo_symbol(latest.ticker), latest["name"]))
        jobs.append((left, Job(symbol, cik,
                               (g.start.min() - timedelta(days=30)).date(),
                               (g.end.max() + timedelta(days=40)).date(), name, left)))
    jobs.sort(key=lambda j: (not j[0], j[1].symbol))  # leavers first
    market = Job(MARKET, MARKET, date.fromisoformat(start), date.fromisoformat(end))
    return [market] + [j for _, j in jobs]


def _tiingo_get(path: str, token: str):
    headers = {"Authorization": f"Token {token}", "Content-Type": "application/json"}
    req = urllib.request.Request(f"https://api.tiingo.com/tiingo/daily/{path}", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        if e.code == 404:
            raise LookupError(path) from e
        raise


def fetch_tiingo(job: Job, token: str) -> list[dict]:
    """Daily rows for one symbol. Raises LookupError when Tiingo does not know the symbol."""
    q = urllib.parse.urlencode({"startDate": job.start.isoformat(), "endDate": job.end.isoformat()})
    return _tiingo_get(f"{urllib.parse.quote(job.symbol)}/prices?{q}", token)


def tiingo_name(job: Job, token: str) -> str:
    """The company name Tiingo has for this symbol (its metadata endpoint)."""
    return _tiingo_get(urllib.parse.quote(job.symbol), token).get("name") or ""  # null for some


def same_company(ours: str, theirs: str) -> bool:
    """Loose name match: one normalised name contains the other ('Twitter' vs 'TWITTER INC')."""
    from signaldesk.universe import norm

    a, b = norm(ours), norm(theirs)
    return bool(a and b) and (a in b or b in a)


def used_this_month(conn: psycopg.Connection) -> set[str]:
    rows = conn.execute(
        """SELECT DISTINCT symbol FROM price_fetches
           WHERE source = %s AND fetched_at >= date_trunc('month', now())""", (SOURCE,)).fetchall()
    return {r[0] for r in rows}


def _mismatch(ours: str, theirs: str) -> str:
    return f"Tiingo: {theirs!r}, ours: {ours!r}"


def undone(conn: psycopg.Connection, jobs: list[Job]) -> list[Job]:
    """Jobs not yet fetched. A missing or mismatched one is settled until its symbol or name is
    corrected in TIINGO."""
    rows = conn.execute("SELECT series, symbol, status, detail FROM price_fetches WHERE source = %s",
                        (SOURCE,)).fetchall()
    ok = {r[0] for r in rows if r[2] == "ok"}
    missing = {(r[0], r[1]) for r in rows if r[2] == "not_found"}
    mismatched = [(r[0], r[1], r[3] or "") for r in rows if r[2] == "name_mismatch"]
    return [j for j in jobs if j.series not in ok and (j.series, j.symbol) not in missing
            and not any(s == j.series and sym == j.symbol and d.endswith(f"ours: {j.name!r}")
                        for s, sym, d in mismatched)]


def run(conn: psycopg.Connection, jobs: list[Job], *, token: str | None = None,
        fetch: Callable[[Job, str], list[dict]] = fetch_tiingo,
        name_of: Callable[[Job, str], str] = tiingo_name, wait: float = SECONDS_PER_REQUEST,
        limit: int | None = None, monthly: int = MONTHLY_SYMBOLS) -> dict[str, int]:
    """Fetch every job not yet done, stopping at this month's symbol cap. Returns counts by status."""
    token = token or os.environ.get("TIINGO_API_KEY", "")
    if not token:
        raise RuntimeError("add TIINGO_API_KEY to .env (free account at tiingo.com)")
    todo, used = undone(conn, jobs), used_this_month(conn)
    counts = {"ok": 0, "not_found": 0, "name_mismatch": 0, "error": 0, "left": len(todo)}
    capped = 0
    for n, j in enumerate(todo):
        if limit is not None and n >= limit:
            break
        if j.symbol not in used and len(used) >= monthly:
            capped += 1
            continue
        if n:
            time.sleep(wait)
        used.add(j.symbol)
        status, rows, detail = "ok", [], None
        try:
            if j.check_name:  # a ticker freed by a company that left may now belong to another one
                theirs = name_of(j, token)
                time.sleep(wait)
                if not same_company(j.name, theirs):
                    status, detail = "name_mismatch", _mismatch(j.name, theirs)
            if status == "ok":
                rows = fetch(j, token)
        except LookupError:
            status = "not_found"
        except Exception as e:  # noqa: BLE001 - logged and retried on the next run
            status, detail = "error", repr(e)[:500]
        if status == "ok" and not rows:
            status = "not_found"
        with conn.transaction():
            conn.cursor().executemany(
                """INSERT INTO prices (series, day, open, high, low, close, volume, adj_open, adj_close,
                       source) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
                [(j.series, r["date"][:10], r.get("open"), r.get("high"), r.get("low"), r.get("close"),
                  r.get("volume"), r.get("adjOpen"), r.get("adjClose"), SOURCE) for r in rows])
            conn.execute(
                """INSERT INTO price_fetches (source, symbol, series, start_day, end_day, status, rows,
                       detail) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
                (SOURCE, j.symbol, j.series, j.start, j.end, status, len(rows), detail))
        counts[status] += 1
        counts["left"] -= 1
        log.info("%s %s (%s): %s, %d days", j.symbol, j.series, j.start, status, len(rows))
    if capped:
        log.info("monthly cap of %d symbols reached; %d companies wait for next month", monthly, capped)
    return counts
