"""The accuracy test for live alerts: are "raised" and "lowered" right at least 90% of the time?

Fixed before any result was read (docs/PRD.md, 24 Dec 2026):
- "2026":  every release from today's S&P 500 published in 2026 and stored by 23 Dec 2026.
- "older": 2019-2025 releases never used before, in random order, until OLDER_LOWERED "lowered" alerts are
  found. Lowered alerts are too rare in 2026 alone. Reported separately from 2026.
- The sheet: up to PER_LABEL raised alerts from 2026 at random, every lowered alert up to PER_LABEL (2026
  first), and NOT_SURE releases held back as "not sure", shuffled so a reader cannot tell which is which.
"""

from __future__ import annotations

import csv
import logging
from collections import Counter
from pathlib import Path

import psycopg

from signaldesk import clarity
from signaldesk.config import REPO_ROOT, settings
from signaldesk.guidance import KIND, _draw, find_passage
from signaldesk.llm import default_backend
from signaldesk.parse import html_to_text

log = logging.getLogger(__name__)

PER_LABEL, OLDER_LOWERED, NOT_SURE = 100, 75, 40


def pool_documents(conn: psycopg.Connection, pool: str) -> list[tuple[int, str]]:
    """(document id, raw path) of a pool's releases, in a fixed random order."""
    if pool == "2026":
        tickers = (REPO_ROOT / "eval/universe/sp500_current.tickers").read_text().splitlines()
        ciks = [line.split()[1] for line in tickers if line and line[0] != "#"]
        rows = conn.execute(
            """SELECT d.id, d.raw_path FROM documents d JOIN companies c ON c.id = d.company_id
               WHERE d.form = '8-K' AND d.doc_kind = 'ex99_1' AND c.cik = ANY(%s)
                 AND d.published_at >= '2026-01-01' AND d.published_at < '2026-12-24'""", (ciks,)).fetchall()
    elif pool == "older":
        with (REPO_ROOT / "eval/labels/guidance.csv").open(newline="") as f:
            hand = [int(r["document_id"]) for r in csv.DictReader(f)]
        rows = conn.execute(
            """SELECT d.id, d.raw_path FROM documents d
               WHERE d.form = '8-K' AND d.doc_kind = 'ex99_1' AND d.id <> ALL(%s)
                 AND d.published_at >= '2019-01-01' AND d.published_at < '2026-01-01'
                 AND NOT EXISTS (SELECT 1 FROM signals s WHERE s.document_id = d.id AND s.kind = %s
                                 AND s.extractor LIKE 'guidance-%%')""", (hand, KIND)).fetchall()
    else:
        raise ValueError("pool must be 2026 or older")
    return sorted(rows, key=lambda r: _draw(r[0]))


def label_pool(conn: psycopg.Connection, pool: str, skip: int = 0) -> str:
    """Label the pool with the live rule. Once the sheet has its raised and not-sure releases (it takes the
    first ones in this order), and always for "older", only lowered alerts matter: the model is not asked
    about anything else. "older" stops once there are enough. skip: releases an earlier run went through."""
    b = default_backend()
    done = dict(conn.execute("SELECT document_id, value FROM signals WHERE kind = %s AND extractor = %s",
                             (KIND, clarity.extractor(b))).fetchall())
    docs, seen = pool_documents(conn, pool), Counter()
    for n, (doc_id, raw_path) in enumerate(docs, 1):
        value = done.get(doc_id)
        if value is None and n > skip:
            all_labels = pool == "2026" and (seen["raised"] < PER_LABEL or seen[clarity.NOT_SURE] < NOT_SURE)
            raw = (settings.data_dir / raw_path).read_bytes()
            text = html_to_text(raw)
            if all_labels or clarity.clear_direction(text, find_passage(text))[0] == "lowered":
                value = clarity.save_alert(conn, doc_id, raw, backend=b)
        seen[value] += 1
        if n % 100 == 0:
            log.info("%s: %d/%d releases", pool, n, len(docs))
        if pool == "older" and seen["lowered"] == OLDER_LOWERED:
            break
    return f"{pool}: went through {n} of {len(docs)} releases"


SHEET = REPO_ROOT / "eval/labels/alerts.csv"
COLUMNS = ["id", "document_id", "pool", "ticker", "published_at", "source_url", "alert", "quote",
           "reader_1", "reader_2", "owner", "note"]


def write_sheet(conn: psycopg.Connection, reading_dir: Path) -> int:
    """Draw the sheet and write one text file per release for the readers, without the alert."""
    if SHEET.exists():
        raise FileExistsError(f"{SHEET} exists; it is drawn once")
    found = {r[0]: r[1:] for r in conn.execute(
        """SELECT d.id, s.value, s.quote, c.ticker, d.published_at, d.source_url, d.raw_path
           FROM signals s JOIN documents d ON d.id = s.document_id JOIN companies c ON c.id = d.company_id
           WHERE s.kind = %s AND s.extractor = %s""", (KIND, clarity.extractor(default_backend()))).fetchall()}
    order = [(i, p) for p in ("2026", "older") for i, _ in pool_documents(conn, p) if i in found]
    picked: list[tuple[int, str]] = []
    for value, limit, pools in (("raised", PER_LABEL, ("2026",)), ("lowered", PER_LABEL, ("2026", "older")),
                                (clarity.NOT_SURE, NOT_SURE, ("2026",))):
        picked += [(i, p) for i, p in order if found[i][0] == value and p in pools][:limit]
    picked.sort(key=lambda x: _draw(-x[0]))  # a fresh shuffle, so position says nothing about the alert
    reading_dir.mkdir(parents=True, exist_ok=True)
    with SHEET.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(COLUMNS)
        for n, (i, pool) in enumerate(picked, 1):
            value, quote, ticker, at, url, raw_path = found[i]
            w.writerow([f"a-{n:03d}", i, pool, ticker, at.isoformat(), url, value, quote or "", "", "", "", ""])
            text = html_to_text((settings.data_dir / raw_path).read_bytes())
            (reading_dir / f"a-{n:03d}.txt").write_text(
                f"{ticker}, {at.date()}\n\nSTART OF RELEASE\n{text[:800]}\n\nWHAT IT SAYS ABOUT ITS FORECAST\n"
                f"{find_passage(text, limit=6000) or '(no forecast wording found)'}\n")
    return len(picked)


def score(rows: list[dict]) -> dict:
    """Correct alerts per pool and label. The answer is the owner's if given, else what both readers said;
    a release they disagree on counts as open until the owner settles it."""
    out: dict = {}
    for r in rows:
        agreed = r["reader_1"] if r["reader_1"] == r["reader_2"] != "unclear" else ""
        answer = r["owner"] or agreed
        s = out.setdefault((r["pool"], r["alert"]), {"right": 0, "wrong": 0, "open": 0})
        if not answer:
            s["open"] += 1
        elif r["alert"] == clarity.NOT_SURE:  # held back: was there a clear change to report after all?
            s["wrong" if answer in ("raised", "lowered") else "right"] += 1
        else:
            s["right" if answer == r["alert"] else "wrong"] += 1
    return out


def interval(right: int, n: int) -> tuple[float, float]:
    """95% Wilson interval for a share. Unlike resampling it stays honest when nearly all are right."""
    z = 1.96
    mid, half = right / n + z * z / (2 * n), z * ((right / n * (1 - right / n) + z * z / (4 * n)) / n) ** 0.5
    return max(0.0, (mid - half) / (1 + z * z / n)), min(1.0, (mid + half) / (1 + z * z / n))
