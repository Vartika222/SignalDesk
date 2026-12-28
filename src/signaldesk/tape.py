"""The tape: every labelled earnings release and what else was filed lately, all the public site needs.

A scheduled GitHub job keeps it fresh without this laptop: it starts from the tape already online, stores
what the SEC has published since, labels that, and puts the longer tape back (.github/workflows/pages.yml).
What belongs on the tape, for this file and for the Go server alike, is defined in db/migrations/012_tape.sql.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import psycopg


def companies(watched: str) -> dict[str, tuple[str, str]]:
    """CIK -> (ticker, name) from the files the watcher follows, commas between:
    "AAPL 0000320193  # Apple Inc."."""
    out: dict[str, tuple[str, str]] = {}
    for line in "\n".join(Path(p).read_text() for p in str(watched).split(",")).splitlines():
        entry, _, name = line.partition("#")
        f = entry.split()
        if len(f) >= 2:
            out.setdefault(f[1], (f[0], name.strip()))  # two share classes are one company
    return out


def merge(online: dict, ours: dict) -> dict:
    """Both tapes as one. The SEC was checked for the online one last, so the later time holds for both."""
    releases = {r["id"]: r for r in online["releases"] + ours["releases"]}
    events = {e["id"]: e for e in online.get("events", []) + ours.get("events", [])}
    return {"updated": max(online["updated"], ours["updated"], key=datetime.fromisoformat),
            "releases": _newest_first(releases), "events": _newest_first(events)}


def _newest_first(releases: dict[str, dict]) -> list[dict]:
    return sorted(releases.values(), reverse=True,
                  key=lambda r: (datetime.fromisoformat(r["accepted_at"]), r["id"]))


def export(conn: psycopg.Connection, watched: dict[str, tuple[str, str]], old: dict | None = None) -> dict:
    """Labelled releases and recent events, newest first, on top of those in `old`."""
    rows = conn.execute(
        """SELECT accession_no, cik, published_at, source_url, label, quote, quote_check FROM earnings_releases
           WHERE label IS NOT NULL AND published_at >= releases_since() AND cik = ANY(%s)""",
        (list(watched),)).fetchall()
    releases = {r["id"]: r for r in (old or {}).get("releases", [])}
    for id_, cik, at, url, label, quote, check in rows:
        ticker, name = watched[cik]
        releases[id_] = {"id": id_, "ticker": ticker, "company": name,
                         "accepted_at": at.astimezone(UTC).isoformat(),
                         "status": "done", "url": url, "label": label, "quote": quote, "check": check}
    cutoff = conn.execute("SELECT events_since()").fetchone()[0]
    events = {e["id"]: e for e in (old or {}).get("events", [])
              if datetime.fromisoformat(e["accepted_at"]) > cutoff}
    for id_, cik, at, *rest in conn.execute(
            """SELECT id, cik, accepted_at, url, items, action, who, role, shares, value, planned, excerpt
               FROM events WHERE cik = ANY(%s) AND accepted_at > %s""", (list(watched), cutoff)):
        ticker, name = watched[cik]
        names = ("url", "items", "action", "who", "role", "shares", "value", "planned", "excerpt")
        events[id_] = {"id": id_, "ticker": ticker, "company": name,
                       "accepted_at": at.astimezone(UTC).isoformat(),
                       **{k: v for k, v in zip(names, rest, strict=True) if v is not None}}
    # The hourly job looks for new filings from this time on, so it may not be later than one that is still
    # missing here: not stored yet, or not labelled. What still fails six hours after it was filed is given up.
    polled = conn.execute(
        """SELECT least(p.at,
             (SELECT min(accepted_at) FROM filings WHERE status IN ('queued', 'failed') AND cik = ANY(%(ciks)s)
                AND NOT (last_error IS NOT NULL AND accepted_at < p.at - interval '6 hours')),
             (SELECT min(published_at) FROM earnings_releases
                WHERE label IS NULL AND published_at >= releases_since() AND cik = ANY(%(ciks)s)))
           FROM watch_state p WHERE p.name = 'poll'""",
        {"ciks": list(watched)}).fetchone()
    return {"updated": polled[0].astimezone(UTC).isoformat() if polled else (old or {}).get("updated"),
            "releases": _newest_first(releases), "events": _newest_first(events)}


def seed(conn: psycopg.Connection, published: dict) -> None:
    """Mark what is online as done, and start the watcher from the last time the SEC was checked."""
    with conn.cursor() as cur:
        cur.executemany(
            """INSERT INTO filings (accession_no, cik, company, items, filed_date, accepted_at,
                                    seen_by, live, status)
               VALUES (%(id)s, '', %(company)s, '2.02', %(accepted_at)s::timestamptz::date, %(accepted_at)s,
                       'feed', false, 'done')
               ON CONFLICT DO NOTHING""", published["releases"])
        cur.executemany("""INSERT INTO watch_state (name, at) VALUES (%s, %s)
                           ON CONFLICT (name) DO UPDATE SET at = EXCLUDED.at""",
                        [(name, published["updated"]) for name in ("poll", "insiders", "abroad", "sweep")])
