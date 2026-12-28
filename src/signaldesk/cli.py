"""signaldesk command line."""

from __future__ import annotations

import json
import logging
import textwrap
from datetime import datetime
from pathlib import Path

import typer

from signaldesk import db, pipeline
from signaldesk.chunk import CHUNKERS
from signaldesk.embed import MODELS

app = typer.Typer(no_args_is_help=True, add_completion=False)
db_app = typer.Typer(no_args_is_help=True)
label_app = typer.Typer(no_args_is_help=True, help="Helpers for writing gold labels.")
app.add_typer(db_app, name="db")
app.add_typer(label_app, name="label")


@app.callback()
def _main(verbose: bool = typer.Option(True, "--verbose/--quiet")):
    logging.basicConfig(level=logging.INFO if verbose else logging.WARNING,
                        format="%(asctime)s %(levelname)s %(message)s", datefmt="%H:%M:%S")


@db_app.command("migrate")
def migrate():
    """Apply pending SQL migrations."""
    applied = db.migrate()
    typer.echo("applied: " + (", ".join(applied) if applied else "nothing (up to date)"))


@app.command()
def parse():
    """Parse raw documents into sections."""
    with db.connect() as conn:
        typer.echo(f"parsed {pipeline.parse_documents(conn)} documents")
        pipeline.label_rows(conn)


@app.command()
def chunk(chunker: list[str] = typer.Option(list(CHUNKERS), help="chunker config(s)")):
    """Chunk sections with one or more chunker configs."""
    with db.connect() as conn:
        for c in chunker:
            typer.echo(f"{c}: {pipeline.chunk_sections(conn, c)} new chunks")


@app.command()
def embed(
    model: list[str] = typer.Option(list(MODELS), help="embedding model key(s)"),
    chunker: list[str] = typer.Option(list(CHUNKERS), help="chunker config(s)"),
):
    """Embed chunks for every (model, chunker) pair."""
    with db.connect() as conn:
        for m in model:
            for c in chunker:
                typer.echo(f"{m} × {c}: {pipeline.embed_chunks(conn, m, c)} new embeddings")


@app.command()
def index():
    """parse → chunk (all configs) → embed (all models)."""
    with db.connect() as conn:
        pipeline.parse_documents(conn)
        pipeline.label_rows(conn)
        for c in CHUNKERS:
            pipeline.chunk_sections(conn, c)
            for m in MODELS:
                pipeline.embed_chunks(conn, m, c)
    typer.echo("index up to date")


def _show(conn, ids: list[int], width: int = 100, max_chars: int = 600):
    rows = {r[0]: r[1:] for r in conn.execute(
        """SELECT c.id, co.ticker, d.form, d.accession_no, c.section, d.published_at, c.text
           FROM chunks c JOIN documents d ON d.id = c.document_id
           JOIN companies co ON co.id = c.company_id WHERE c.id = ANY(%s)""", (ids,))}
    for rank, cid in enumerate(ids, 1):
        t, form, acc, sec, pub, text = rows[cid]
        typer.secho(f"\n#{rank}  chunk {cid}  {t} {form} {acc}  [{sec}]  published {pub:%Y-%m-%d %H:%M}Z",
                    bold=True)
        body = text if len(text) <= max_chars else text[:max_chars] + " …"
        typer.echo(textwrap.fill(body, width=width, replace_whitespace=False))


FROZEN = "reports/03_frozen_config.json"


def _config(path: str = FROZEN):
    """The search config chosen in notebook 03 (defaults if the notebook hasn't run)."""
    from signaldesk.config import REPO_ROOT
    from signaldesk.search import SearchConfig

    p = REPO_ROOT / path
    return SearchConfig(**json.loads(p.read_text())) if p.exists() else SearchConfig()


def _search_and_show(query: str, tickers: list[str] | None, as_of: str | None, cfg) -> None:
    from signaldesk.search import search as run_search

    with db.connect() as conn:
        hits = run_search(conn, query, cfg, tickers=tickers,
                          as_of=datetime.fromisoformat(as_of) if as_of else None)
        if not hits:
            typer.echo("No passages matched (check the ticker and as-of date).")
        _show(conn, [h.chunk_id for h in hits])


@app.command()
def search(
    query: str,
    ticker: list[str] = typer.Option(None),
    as_of: str = typer.Option(None, help="ISO time; only documents published at or before it"),
    mode: str = typer.Option(None, help="vector | keyword | hybrid (default: frozen config)"),
    k: int = 5,
):
    """Search the index with the same pipeline `ask` uses, and print passages."""
    cfg = _config().but(k=k, **({"mode": mode} if mode else {}))
    _search_and_show(query, ticker, as_of, cfg)


@label_app.command("find")
def label_find(query: str, ticker: list[str] = typer.Option(None), k: int = 8):
    """Find candidate passages for a question you are labelling (the pipeline `ask` uses).

    Copy the exact sentence(s) that answer the question into the "quote" field of your JSONL."""
    _search_and_show(query, ticker, None, _config().but(k=k))


@label_app.command("check")
def label_check(path: str):
    """Validate a questions JSONL file: every gold quote must exist in its filing."""
    from signaldesk.evaluation import load_questions, resolve_gold

    qs = load_questions(path)
    bad = 0
    with db.connect() as conn:
        for q in qs:
            _, errors = resolve_gold(conn, q)
            for e in errors:
                typer.secho(e, fg="red")
            bad += bool(errors)
    splits: dict[str, int] = {}
    for q in qs:
        splits[q.split] = splits.get(q.split, 0) + 1
    typer.echo(f"{len(qs)} questions {splits}; {bad} with errors")
    raise typer.Exit(1 if bad else 0)


@app.command("ask")
def ask_cmd(
    question: str,
    ticker: list[str] = typer.Option(None),
    as_of: str = typer.Option(None, help="ISO time; only filings published at or before it"),
    config: str = typer.Option(FROZEN, help="search config chosen in notebook 03"),
):
    """Answer a question from the filings with verified quotes (SIGNALDESK_LLM=ollama or ANTHROPIC_API_KEY)."""
    from signaldesk.answer import ask

    cfg = _config(config)
    with db.connect() as conn:
        a = ask(conn, question, cfg=cfg, tickers=ticker, as_of=datetime.fromisoformat(as_of) if as_of else None)
    colour = {"answered": "green"}.get(a.status, "yellow")
    typer.secho(f"\n[{a.status}] {a.answer}", fg=colour, bold=True)
    for c in a.claims:
        mark = "✓" if c.ok else "✗"
        typer.echo(f"  {mark} {c.passage_id} ({c.result}): \"{c.quote}\"")
    typer.echo("\nSources:")
    for p in a.passages:
        typer.echo(f"  {p.pid} {p.ticker} {p.form} [{p.section}] {p.published_at:%Y-%m-%d}  {p.source_url}")


@app.command("grades")
def grades_cmd(path: str = "reports/03_answers_for_grading.csv"):
    """Summarise hand grades from the grading page: faithfulness and correctness with 95% CIs."""
    from signaldesk.config import REPO_ROOT
    from signaldesk.grading import summary

    for col, s in summary(REPO_ROOT / path).items():
        note = "N/A excluded" if col == "faithful" else "all questions"
        if not s["n"]:
            typer.echo(f"{col}: not graded yet")
            continue
        typer.echo(f"{col}: {s['mean']:.2f} [{s['lo']:.2f}, {s['hi']:.2f}]  n={s['n']} of {s['rows']} ({note})")


@app.command("universe-current")
def universe_current_cmd(out: str = "eval/universe/sp500_current.tickers"):
    """Refresh the list of today's S&P 500 companies that `make watch` follows."""
    from signaldesk import universe

    typer.echo(f"{universe.write_current(Path(out))} companies -> {out}")


@app.command("universe")
def universe_cmd(start: str = "2019-01-01", end: str = "2025-12-31",
                 out: str = "eval/universe/sp500_2019_2025.csv"):
    """Build the S&P 500 study universe (leavers included), each member matched to its CIK."""
    from signaldesk import universe

    u = universe.build(start, end, Path(out))
    typer.echo(f"{len(u)} stays, {u.cik[u.cik != ''].nunique()} companies with a CIK -> {out}")
    for r in u[u.cik == ""].itertuples():
        typer.echo(f"  no CIK: {r.ticker} {r.name} ({r.start.date()} to {r.end.date()}): {r.match}")


@app.command("guidance")
def guidance_cmd(start: str = "2019-01-01", end: str = "2026-01-01",
                 limit: int = typer.Option(None, help="stop after this many releases"),
                 share: float = typer.Option(None, help="only this random share of the releases the event"
                                                        " study can use (0.15 = the study's sample)"),
                 universe_csv: str = "eval/universe/sp500_2019_2025.csv"):
    """Label each earnings release raised / lowered / ... (resumes where a stopped run left off)."""
    from signaldesk import guidance

    with db.connect() as conn:
        only = guidance.study_sample(conn, Path(universe_csv), share) if share is not None else None
        typer.echo(f"processed {guidance.run(conn, start=start, end=end, limit=limit, only=only)} releases")


@app.command("watch-labels")
def watch_labels_cmd(once: bool = typer.Option(False, help="stop when nothing is waiting")):
    """Label each release `make watch` stores: raised, lowered or not sure. Runs until stopped."""
    import logging
    import time

    from signaldesk import clarity

    log = logging.getLogger(__name__)
    while True:
        try:
            with db.connect() as conn:
                while True:
                    clarity.label_filings(conn)
                    if once:
                        return
                    time.sleep(5)
        except Exception as e:  # noqa: BLE001 - e.g. Ollama or Postgres restarting; nothing is lost, so wait
            if once:
                raise
            log.error("labelling stopped, trying again in 30 s: %s", e)
            time.sleep(30)


@app.command("board-label")
def board_label_cmd(day: datetime = typer.Option("2026-10-29", formats=["%Y-%m-%d"], help="US day to replay")):
    """Label one past day for the board's replay, and recent releases for its company pages (resumes)."""
    from signaldesk import clarity

    with db.connect() as conn:
        typer.echo(f"labelled {clarity.label_board(conn, day.date())} releases")


WATCHED = "eval/universe/sp500_current.tickers"


@app.command("season-label")
def season_label_cmd(since: datetime = typer.Option("2026-01-01", formats=["%Y-%m-%d"]),
                     watched: str = WATCHED):
    """Label every release today's S&P 500 companies filed since a day, for the terminal (hours; resumes)."""
    from signaldesk import clarity, tape

    with db.connect() as conn:
        n = clarity.label_since(conn, since.date(), list(tape.companies(watched)))
        typer.echo(f"labelled {n} releases")


TAPE = "board/demo/tape.json"


@app.command("tape")
def tape_cmd(since: str = "2026-01-01", watched: str = f"{WATCHED},eval/universe/india.tickers",
             add: bool = typer.Option(False, help="keep what the file already holds")):
    """Save every labelled release since a day as one file, for the public site."""
    from signaldesk import tape

    out = Path(TAPE)
    old = json.loads(out.read_text()) if add else None
    with db.connect() as conn:
        new = tape.export(conn, since, tape.companies(watched), old)
    out.write_text(json.dumps(new, ensure_ascii=False, separators=(",", ":")) + "\n")
    typer.echo(f"{len(new['releases'])} releases, SEC last checked {new['updated']}")


@app.command("tape-online")
def tape_online_cmd(online: Path):
    """GitHub job only: add the tape already online to ours, and tell the empty database what it holds."""
    from signaldesk import tape

    both = tape.merge(json.loads(online.read_text()), json.loads(Path(TAPE).read_text()))
    Path(TAPE).write_text(json.dumps(both, ensure_ascii=False, separators=(",", ":")) + "\n")
    with db.connect() as conn:
        tape.seed(conn, both)


@app.command("demo-answers")
def demo_answers_cmd(out: str = "board/demo/answers.json"):
    """Save the hand-graded held-out answers for the public demo (no model calls: stored replies only)."""
    from signaldesk.grading import graded_answers

    with db.connect() as conn:
        rows = graded_answers(conn, "reports/03_answers_for_grading.csv", "eval/questions/heldout.jsonl")
    Path(out).write_text(json.dumps(rows, indent=1, ensure_ascii=False) + "\n")
    typer.echo(f"saved {len(rows)} answers, {sum(r['correct'] for r in rows)} graded correct")


@app.command("alert-test-label")
def alert_test_label_cmd(pool: str = typer.Argument(help="2026 or older"),
                         skip: int = typer.Option(0, help="releases an earlier run already went through")):
    """Label the releases the live-alert accuracy test draws from (resumes where a stopped run left off)."""
    from signaldesk import alert_test

    with db.connect() as conn:
        typer.echo(alert_test.label_pool(conn, pool, skip))


@app.command("guidance-eval")
def guidance_eval_cmd(split: str = "dev", sheet: str = "eval/labels/guidance.csv"):
    """Agreement between the guidance extractor and the hand labels, with a 95% bootstrap CI."""
    from collections import Counter

    from signaldesk import guidance
    from signaldesk.evaluation import bootstrap_ci

    with db.connect() as conn:
        rows = guidance.score(conn, Path(sheet), split)
    top = Counter(r["human"] for r in rows).most_common(1)[0]
    for name, part in (("all", rows), ("without AI-helped labels", [r for r in rows if not r["helped"]])):
        mean, lo, hi = bootstrap_ci([r["human"] == r["model"] for r in part])
        typer.echo(f"{split}, {name}: {mean:.2f} [{lo:.2f}, {hi:.2f}] n={len(part)}")
    typer.echo(f"always guessing '{top[0]}': {top[1] / len(rows):.2f}")
    for label in guidance.LABELS:
        said = [r for r in rows if r["model"] == label]
        true = [r for r in rows if r["human"] == label]
        hit = sum(r["human"] == label for r in said)
        typer.echo(f"  {label:10} precision {hit}/{len(said)}  recall {hit}/{len(true)}")
    for r in rows:
        if r["human"] != r["model"]:
            typer.echo(f"  {r['id']} {r['ticker']}: human {r['human']}, model {r['model']} ({r['check']})")


@app.command("prices")
def prices_cmd(universe_csv: str = "eval/universe/sp500_2019_2025.csv",
               limit: int = typer.Option(None, help="stop after this many companies")):
    """Fill the daily price cache from Tiingo's free tier (500 symbols a month; resumes)."""
    from signaldesk import prices

    with db.connect() as conn:
        c = prices.run(conn, prices.plan(Path(universe_csv)), limit=limit)
    typer.echo(", ".join(f"{k} {v}" for k, v in c.items()))


@app.command("worker")
def worker_cmd(port: int = 8001, config: str = typer.Option(FROZEN, help="search config from notebook 03")):
    """Run the answer worker the Go API calls (localhost only)."""
    from signaldesk.worker import serve

    serve("127.0.0.1", port, _config(config))


if __name__ == "__main__":
    app()
