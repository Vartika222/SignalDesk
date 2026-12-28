"""The tape: every labelled earnings release in one file, which is all the public site needs.

A scheduled GitHub job keeps it fresh without this laptop: it starts from the tape already online, stores
what the SEC has published since, labels that, and puts the longer tape back (.github/workflows/pages.yml).
"""

from __future__ import annotations

from datetime import datetime
from pathlib import Path

import psycopg

from signaldesk.clarity import VERSION


def companies(watched: str) -> dict[str, tuple[str, str]]:
    """CIK -> (ticker, name) from the file the watcher follows: "AAPL 0000320193  # Apple Inc."."""
    out: dict[str, tuple[str, str]] = {}
    for line in Path(watched).read_text().splitlines():
        entry, _, name = line.partition("#")
        f = entry.split()
        if len(f) >= 2:
            out.setdefault(f[1], (f[0], name.strip()))  # two share classes are one company
    return out


def merge(online: dict, ours: dict) -> dict:
    """Both tapes as one. The SEC was checked for the online one last, so the later time holds for both."""
    releases = {r["id"]: r for r in online["releases"] + ours["releases"]}
    return {"updated": max(online["updated"], ours["updated"], key=datetime.fromisoformat),
            "releases": _newest_first(releases)}


def _newest_first(releases: dict[str, dict]) -> list[dict]:
    return sorted(releases.values(), reverse=True,
                  key=lambda r: (datetime.fromisoformat(r["accepted_at"]), r["id"]))


def export(conn: psycopg.Connection, since: str, watched: dict[str, tuple[str, str]],
           old: dict | None = None) -> dict:
    """Labelled releases, newest first, on top of those in `old`."""
    rows = conn.execute(
        """SELECT d.accession_no, c.cik, d.published_at, d.source_url, s.value, s.quote, s.quote_check
           FROM documents d JOIN companies c ON c.id = d.company_id
           JOIN signals s ON s.document_id = d.id AND s.kind = 'guidance_direction' AND s.extractor LIKE %s
           WHERE d.form = '8-K' AND d.doc_kind = 'ex99_1' AND d.published_at >= %s AND c.cik = ANY(%s)""",
        (f"{VERSION}/%", since, list(watched))).fetchall()
    releases = {r["id"]: r for r in (old or {}).get("releases", [])}
    for id_, cik, at, url, label, quote, check in rows:
        ticker, name = watched[cik]
        releases[id_] = {"id": id_, "ticker": ticker, "company": name, "accepted_at": at.isoformat(),
                         "status": "done", "url": url, "label": label, "quote": quote, "check": check}
    polled = conn.execute("SELECT at FROM watch_state WHERE name = 'poll'").fetchone()
    return {"updated": polled[0].isoformat() if polled else (old or {}).get("updated"),
            "releases": _newest_first(releases)}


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
                        [(name, published["updated"]) for name in ("poll", "sweep")])
