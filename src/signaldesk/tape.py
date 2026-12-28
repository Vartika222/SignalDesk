"""The tape: every labelled earnings release and what else was filed lately, all the public site needs.

A scheduled GitHub job keeps it fresh without this laptop: it starts from the tape already online, stores
what the SEC has published since, labels that, and puts the longer tape back (.github/workflows/pages.yml).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import psycopg

from signaldesk.clarity import VERSION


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


def export(conn: psycopg.Connection, since: str, watched: dict[str, tuple[str, str]],
           old: dict | None = None) -> dict:
    """Labelled releases and the last 90 days of events, newest first, on top of those in `old`."""
    rows = conn.execute(
        """SELECT d.accession_no, c.cik, d.published_at, d.source_url, s.value, s.quote, s.quote_check
           FROM documents d JOIN companies c ON c.id = d.company_id
           JOIN signals s ON s.document_id = d.id AND s.kind = 'guidance_direction' AND s.extractor LIKE %s
           WHERE d.form = '8-K' AND d.doc_kind = 'ex99_1' AND d.published_at >= %s AND c.cik = ANY(%s)""",
        (f"{VERSION}/%", since, list(watched))).fetchall()
    releases = {r["id"]: r for r in (old or {}).get("releases", [])}
    for id_, cik, at, url, label, quote, check in rows:
        ticker, name = watched[cik]
        releases[id_] = {"id": id_, "ticker": ticker, "company": name,
                         "accepted_at": at.astimezone(UTC).isoformat(),
                         "status": "done", "url": url, "label": label, "quote": quote, "check": check}
    cutoff = datetime.now(UTC) - timedelta(days=90)  # as in board.go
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
    polled = conn.execute("SELECT at FROM watch_state WHERE name = 'poll'").fetchone()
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
