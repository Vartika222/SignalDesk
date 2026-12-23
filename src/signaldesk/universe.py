"""The Phase 3 study universe: every S&P 500 member over a window, including companies that left.

Membership comes from Wikipedia: today's constituents plus the dated log of index changes, undone
backwards to the window start. Each member is then matched to its SEC CIK, because companies that
left often have no ticker today (or a reused one). The CIK match is checked against EDGAR: the chosen
CIK must have filed earnings releases (8-K Item 2.02) while the company was in the index.
"""

from __future__ import annotations

import bisect
import io
import json
import logging
import os
import re
import time
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path

import pandas as pd

from signaldesk.config import settings

log = logging.getLogger(__name__)

WIKI_API = "https://en.wikipedia.org/w/api.php"
CURRENT_PAGE = "List_of_S&P_500_companies"
CHANGES_PAGE = "Historical_components_of_the_S&P_500"

# Tickers that changed after the company joined: the change log uses the old one, today's table the new.
RENAMES = {"CDAY": "DAY"}
# Hand-checked CIKs for members the automatic match gets wrong or cannot find.
# Each is still checked: it must have filed earnings releases while in the index.
OVERRIDES = {
    "DAY": "0001725057",  # Ceridian HCM, now Dayforce; older "Ceridian" CIKs are a different company
    "DWDP": "0001666700",  # DowDuPont, the same CIK DuPont de Nemours files under today
    "TFCF": "0001308161", "TFCFA": "0001308161",  # Twenty-First Century Fox, two share classes
    "TSS": "0000721683",  # Total System Services
}
# Banks that filed their reports with the FDIC, not the SEC: nothing to download.
NOT_ON_EDGAR = {"FRC": "files with the FDIC", "SBNY": "files with the FDIC"}

_SUFFIX = re.compile(
    r"\b(THE|INC|INCORPORATED|CORP|CORPORATION|CO|COMPANY|COS|LTD|LIMITED|PLC|LLC|LP|NV|SA|AG|SE"
    r"|HOLDINGS?|GROUP|CLASS [A-C])\b"
)


def norm(name: str) -> str:
    """Company name reduced for matching: 'The Walt Disney Company' -> 'WALT DISNEY'."""
    s = name.upper().replace("&", " AND ")
    s = re.sub(r"\(.*?\)|/[A-Z]{2}\b/?", " ", s)  # "(Class A)", EDGAR's "/DE/" state tags
    s = re.sub(r"[^A-Z0-9 ]", " ", s)
    return " ".join(_SUFFIX.sub(" ", s).split())


# --- membership -------------------------------------------------------------------------------


def membership(current: pd.DataFrame, changes: pd.DataFrame, start: str, end: str) -> pd.DataFrame:
    """Who was in the index between start and end (inclusive), and when.

    current: columns ticker, name. changes: columns date, add_t, add_n, rem_t, rem_n (one row per
    change, effective at that day's open; either side may be missing).
    Returns ticker, name, start, end: one row per stay in the index, end = last day in the index.
    """
    w0, w1 = pd.Timestamp(start), pd.Timestamp(end)
    ch = changes.assign(
        add_t=changes.add_t.map(lambda t: RENAMES.get(t, t)),
        rem_t=changes.rem_t.map(lambda t: RENAMES.get(t, t)),
    ).sort_values("date")
    names = dict(zip(current.ticker, current.name, strict=True))
    members = set(current.ticker)
    for r in ch[ch.date > w0].iloc[::-1].itertuples():  # undo changes, newest first
        if isinstance(r.add_t, str):
            if r.add_t not in members and r.date <= w1:
                raise ValueError(f"{r.date.date()}: added {r.add_t} is not a member; add it to RENAMES")
            members.discard(r.add_t)
        if isinstance(r.rem_t, str):
            members.add(r.rem_t)
            names.setdefault(r.rem_t, r.rem_n)

    stays, open_ = [], {t: w0 for t in members}
    for r in ch[(ch.date > w0) & (ch.date <= w1)].itertuples():
        if isinstance(r.rem_t, str) and r.rem_t in open_:
            stays.append((r.rem_t, r.rem_n, open_.pop(r.rem_t), r.date - pd.Timedelta(days=1)))
        if isinstance(r.add_t, str):
            open_[r.add_t] = r.date
            names[r.add_t] = r.add_n
    stays += [(t, names.get(t, t), s, w1) for t, s in open_.items()]
    out = pd.DataFrame(stays, columns=["ticker", "name", "start", "end"])
    return out.sort_values(["ticker", "start"]).reset_index(drop=True)


# --- fetching ---------------------------------------------------------------------------------


def _get(url: str, ua: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept-Encoding": "identity"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def wiki_page(page: str, cache: Path) -> tuple[str, int]:
    """Rendered HTML and revision id of a Wikipedia page (cached, so a rebuild is reproducible)."""
    path = cache / f"{page}.json"
    if not path.exists():
        q = urllib.parse.urlencode({"action": "parse", "page": page, "prop": "text|revid",
                                    "format": "json", "formatversion": 2})
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(_get(f"{WIKI_API}?{q}", "signaldesk-research/0.1"))
    p = json.loads(path.read_text())["parse"]
    return p["text"], p["revid"]


def load_wikipedia(cache: Path) -> tuple[pd.DataFrame, pd.DataFrame, dict]:
    cur_html, cur_rev = wiki_page(CURRENT_PAGE, cache)
    ch_html, ch_rev = wiki_page(CHANGES_PAGE, cache)
    cur = pd.read_html(io.StringIO(cur_html))[0]
    current = pd.DataFrame({"ticker": cur.Symbol, "name": cur.Security,
                            "cik": cur.CIK.map(lambda c: f"{int(c):010d}")})
    ch = pd.read_html(io.StringIO(ch_html))[0].iloc[:, :5]
    ch.columns = ["date", "add_t", "add_n", "rem_t", "rem_n"]
    ch["date"] = pd.to_datetime(ch.date)
    return current, ch, {CURRENT_PAGE: cur_rev, CHANGES_PAGE: ch_rev}


class Edgar:
    """Just enough EDGAR for matching: cached submissions, at most ~7 requests a second."""

    def __init__(self, data_dir: Path):
        self.ua = os.environ.get("SEC_USER_AGENT", "")
        if "@" not in self.ua:
            raise RuntimeError("set SEC_USER_AGENT (name and contact email) in .env")
        self.raw = data_dir / "raw"
        self._last = 0.0

    def _fetch(self, url: str, path: Path) -> bytes:
        if not path.exists():
            time.sleep(max(0.0, self._last + 0.15 - time.monotonic()))
            self._last = time.monotonic()
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(_get(url, self.ua))
        return path.read_bytes()

    def ticker_ciks(self) -> dict[str, str]:
        body = self._fetch("https://www.sec.gov/files/company_tickers.json",
                           self.raw / "company_tickers.json")
        return {r["ticker"].upper(): f"{r['cik_str']:010d}" for r in json.loads(body).values()}

    def name_ciks(self) -> dict[str, set[str]]:
        """Every name EDGAR has ever had for an entity, normalised, to its CIKs."""
        body = self._fetch("https://www.sec.gov/Archives/edgar/cik-lookup-data.txt",
                           self.raw / "cik-lookup-data.txt").decode("latin-1")
        out: dict[str, set[str]] = {}
        for line in body.splitlines():
            name, _, rest = line.rpartition(":")[0].rpartition(":")
            if name and rest.isdigit():
                out.setdefault(norm(name), set()).add(rest)
        return out

    def earnings_dates(self, cik: str, since: pd.Timestamp) -> list[pd.Timestamp]:
        """Filing dates of the company's 8-K Item 2.02 filings, reaching back to since."""
        sub = json.loads(self._fetch(f"https://data.sec.gov/submissions/CIK{cik}.json",
                                     self.raw / "submissions" / f"CIK{cik}.json"))
        pages = [sub["filings"]["recent"]]
        for f in sub["filings"].get("files", [])[:20]:  # older pages, as the Go ingester caches them
            if pd.Timestamp(f["filingTo"]) >= since:
                pages.append(json.loads(self._fetch(f"https://data.sec.gov/submissions/{f['name']}",
                                                    self.raw / "submissions" / f["name"])))
        return [pd.Timestamp(d) for r in pages
                for f, d, i in zip(r["form"], r["filingDate"], r["items"], strict=True)
                if f.startswith("8-K") and "2.02" in i]


# --- matching ---------------------------------------------------------------------------------


def match_ciks(members: pd.DataFrame, current: pd.DataFrame, ticker_ciks: dict[str, str],
               name_ciks: dict[str, set[str]],
               earnings_dates: Callable[[str, pd.Timestamp], list[pd.Timestamp]]) -> pd.DataFrame:
    """Add cik and match (how it was found) to each stay. Unmatched rows get cik ''."""
    table = dict(zip(current.ticker, current.cik, strict=True))
    names = sorted(name_ciks)
    ciks, how = [], []
    for r in members.itertuples():
        if r.ticker in table and r.ticker not in OVERRIDES:  # still a member: Wikipedia's table lists the CIK
            ciks.append(table[r.ticker]); how.append("table")  # noqa: E702
            continue
        if r.ticker in NOT_ON_EDGAR:
            ciks.append(""); how.append(NOT_ON_EDGAR[r.ticker])  # noqa: E702
            continue
        key = norm(r.name)
        cands = {OVERRIDES[r.ticker]} if r.ticker in OVERRIDES else set(name_ciks.get(key, set()))
        if not cands:  # EDGAR's name is longer: "INTERPUBLIC GROUP OF COMPANIES" for "Interpublic Group"
            i = bisect.bisect_left(names, key + " ")
            longer = []
            while i < len(names) and names[i].startswith(key + " "):
                longer.append(names[i]); i += 1  # noqa: E702
            for k in sorted(longer, key=len)[:4]:
                cands |= name_ciks[k]
        if r.ticker in ticker_ciks and r.ticker not in OVERRIDES:
            cands.add(ticker_ciks[r.ticker])
        scored = []
        for c in sorted(cands)[:8]:
            try:
                n = sum(r.start <= d <= r.end + pd.Timedelta(days=5) for d in earnings_dates(c, r.start))
            except Exception as e:  # noqa: BLE001 - a dead CIK is just a non-match
                log.warning("submissions %s: %s", c, e)
                n = 0
            scored.append((n, c))
        best = max(scored, default=(0, ""))
        if best[0] > 0:
            src = "override" if r.ticker in OVERRIDES else "edgar"
            ciks.append(best[1]); how.append(f"{src}:{best[0]} releases")  # noqa: E702
        else:
            ciks.append(""); how.append(f"unmatched ({len(cands)} candidates)")  # noqa: E702
    return members.assign(cik=ciks, match=how)


def build(start: str, end: str, out: Path, data_dir: Path = settings.data_dir) -> pd.DataFrame:
    """Write the universe CSV (and its Wikipedia revision ids next to it); return it."""
    current, changes, revs = load_wikipedia(data_dir / "raw" / "wikipedia")
    edgar = Edgar(data_dir)
    members = membership(current, changes, start, end)
    log.info("%d stays, %d not in today's index", len(members), (~members.ticker.isin(current.ticker)).sum())
    u = match_ciks(members, current, edgar.ticker_ciks(), edgar.name_ciks(), edgar.earnings_dates)
    out.parent.mkdir(parents=True, exist_ok=True)
    u.assign(start=u.start.dt.date, end=u.end.dt.date).to_csv(out, index=False)
    out.with_suffix(".sources.json").write_text(json.dumps(
        {"window": [start, end], "wikipedia_revisions": revs}, indent=2) + "\n")
    # One line per company for the Go ingester: its latest ticker and the CIK to fetch.
    latest = u[u.cik != ""].sort_values("end").drop_duplicates("cik", keep="last").sort_values("ticker")
    out.with_suffix(".tickers").write_text("".join(
        f"{r.ticker} {r.cik}  # {r.name}\n" for r in latest.itertuples()))
    return u


def write_current(out: Path, data_dir: Path = settings.data_dir) -> int:
    """Write today's S&P 500 for the live watcher, one line per company. Always asks Wikipedia again;
    its copy is separate from the study's, which stays pinned."""
    cache = data_dir / "raw" / "wikipedia-current"
    (cache / f"{CURRENT_PAGE}.json").unlink(missing_ok=True)
    html, rev = wiki_page(CURRENT_PAGE, cache)
    t = pd.read_html(io.StringIO(html))[0].drop_duplicates("CIK")
    if not 480 <= len(t) <= 520:
        raise ValueError(f"expected about 500 companies on Wikipedia's page, found {len(t)}")
    out.write_text(f"# S&P 500 from Wikipedia revision {rev}\n" + "".join(
        f"{r.Symbol} {int(r.CIK):010d}  # {r.Security}\n" for r in t.itertuples()))
    return len(t)
