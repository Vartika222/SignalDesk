"""Grade two versions of Ask on the same questions without knowing which version wrote which answer.

    uv run python scripts/compare_versions.py run old.json --src /path/to/old/src
    uv run python scripts/compare_versions.py run new.json
    uv run python scripts/compare_versions.py sheet old.json new.json   # then grade at http://127.0.0.1:8079/grade
    uv run python scripts/compare_versions.py score
"""

from __future__ import annotations

import argparse
import csv
import json
import random
import sys
from pathlib import Path

QUESTIONS = "eval/questions/heldout2.jsonl"
SHEET = Path("reports/04_answers_for_grading.csv")
KEY = Path("reports/04_key.json")  # which row is which version: don't open it before grading


def run(out: Path, src: str | None, questions: str) -> None:
    """Answer every question once with the code in `src` (default: this repo). Continues where it stopped."""
    if src:
        sys.path.insert(0, src)
    import signaldesk
    from signaldesk import llm
    from signaldesk.answer import ask
    from signaldesk.db import connect
    from signaldesk.evaluation import load_questions
    from signaldesk.search import SearchConfig

    if src and not Path(signaldesk.__file__).is_relative_to(Path(src).resolve()):
        sys.exit(f"loaded {signaldesk.__file__}, not the code in {src}")
    cfg = SearchConfig(**json.loads(Path("reports/03_frozen_config.json").read_text()))
    done = json.loads(out.read_text()) if out.exists() else {}
    # Version 1 has one model for everything.
    model = getattr(llm, "answer_backend", llm.default_backend)().model
    with connect() as conn:
        for n, q in enumerate(load_questions(questions), 1):
            if q.id not in done:
                a = ask(conn, q.text, cfg=cfg, tickers=[q.ticker], as_of=q.as_of)
                done[q.id] = {"model": model, "status": a.status, "answer": a.answer,
                              "quotes": [c.quote for c in a.kept], "latency_ms": a.latency_ms}
                out.write_text(json.dumps(done, indent=1, ensure_ascii=False))
            print(f"{n} done", flush=True)


def sheet(old: Path, new: Path, questions: str) -> None:
    """Both answers to each question next to each other, in random order, with the version left out."""
    from signaldesk.evaluation import load_questions

    if SHEET.exists():
        sys.exit(f"{SHEET} exists and may hold grades: move it away first")
    versions = {"old": json.loads(old.read_text()), "new": json.loads(new.read_text())}
    rng, key, rows = random.Random(), {}, []
    for q in load_questions(questions):
        for letter, version in zip("ab", rng.sample(["old", "new"], 2), strict=True):
            a = versions[version][q.id]
            key[f"{q.id}-{letter}"] = version
            quotes = " … ".join(g.quote for g in q.gold)
            rows.append({"id": f"{q.id}-{letter}", "ticker": q.ticker, "question": q.text,
                         "answerable": q.answerable, "answer": a["answer"],
                         "status": "answered" if a["status"] == "answered" else "no answer",
                         "quotes": " || ".join(a["quotes"]),
                         "gold_answer": q.gold_answer + (f"\n\nThe filing: “{quotes}”" if quotes else ""),
                         "correct": ""})
    with SHEET.open("w", newline="") as f:
        w = csv.DictWriter(f, rows[0])
        w.writeheader()
        w.writerows(rows)
    KEY.write_text(json.dumps(key, indent=1))
    print(f"{len(rows)} answers to grade in {SHEET}")


def score() -> None:
    from signaldesk.evaluation import bootstrap_ci

    key = json.loads(KEY.read_text())
    marks: dict[str, dict[str, int]] = {"old": {}, "new": {}}
    with SHEET.open(newline="") as f:
        rows = list(csv.DictReader(f))
    if left := sum(r["correct"] == "" for r in rows):
        sys.exit(f"{left} of {len(rows)} answers are not graded yet")
    for r in rows:
        marks[key[r["id"]]][r["id"][:-2]] = int(r["correct"])
    for version, m in marks.items():
        mean, lo, hi = bootstrap_ci(list(m.values()))
        print(f"{version}: {sum(m.values())} of {len(m)} right, {mean:.0%} [{lo:.0%}, {hi:.0%}]")
    mean, lo, hi = bootstrap_ci([marks["new"][q] - marks["old"][q] for q in marks["old"]])
    print(f"new minus old: {mean:+.0%} [{lo:+.0%}, {hi:+.0%}]")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--questions", default=QUESTIONS)
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("out", type=Path)
    r.add_argument("--src")
    s = sub.add_parser("sheet")
    s.add_argument("old", type=Path)
    s.add_argument("new", type=Path)
    sub.add_parser("score")
    args = p.parse_args()
    if args.cmd == "run":
        run(args.out, args.src, args.questions)
    elif args.cmd == "sheet":
        sheet(args.old, args.new, args.questions)
    else:
        score()
