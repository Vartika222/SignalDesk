# Signal Desk

A live monitor for S&P 500 company filings. It says who raised or cut their forecast, shows the exact sentence, and
answers questions with quotes that code checks against the filing.

**[Open the live terminal](https://vartika222.github.io/SignalDesk/?page=terminal)** · [Watch the 66-second demo](https://vartika222.github.io/SignalDesk/demo.mp4) · [What it does](https://vartika222.github.io/SignalDesk/) · [55 graded answers, mistakes included](https://vartika222.github.io/SignalDesk/?page=answers)

![The terminal: filter to raised forecasts, find Trane Technologies, see the sentence, watch the company, then see Amcor's cut](docs/img/terminal-demo.gif)

- **2,018 earnings releases** from 2026 labelled raised, lowered or not sure. Written rules and a local AI model must
  agree before it makes a call.
- **84% of answers correct** on 55 unseen questions, graded blind. The first version got 75% on the same questions; the
  gap is [too small to prove it is better](#results-so-far).
- **No price drift after raised forecasts**, tested on 509 of them and [published anyway](#do-stocks-drift-after-a-company-changes-its-forecast).
- **Costs nothing to run:** the models are free and small enough for a laptop, and the public site has no server.

**Built with** Go (SEC watcher and API), Python (parsing, retrieval, labels, statistics), Postgres with pgvector, React,
and Ollama.

**Known limits:** search finds the right passage in its top 5 only 62% of the time (target 85%), an answer takes over a
minute and a half on a laptop, and questions cover 10 companies. The current raised/lowered rules are untested until releases
from January 2027. Requirements and findings log: [docs/PRD.md](docs/PRD.md). Research only, not investment advice.

## Who it's for

An analyst or reporter who covers a handful of companies. On 29 October 2026, 69 S&P 500 releases came out, 28 of them
in the hour after 4 pm. They follow their own companies and get a browser notification when one reports: forecast
raised, lowered, or "not sure, read it yourself", with the exact line and a link to the filing. For anything else in
the filings, they can ask a question and get an answer with checked quotes (10 companies so far).

## How Signal Desk Live works

```mermaid
flowchart LR
    SEC["SEC EDGAR"] -->|"checked<br/>every 10 s"| W["Watcher (Go)<br/>keeps S&P 500 earnings,<br/>announcements, insider trades<br/>retries, fills gaps"]
    W --> DB[("Postgres<br/>queue, filings,<br/>labels")]
    DB <--> L["Labeller (Python)<br/>1. wording rules<br/>2. local AI model<br/>both agree: raised or lowered<br/>otherwise: not sure"]
    DB --> API["API (Go)"]
    API --> B["Terminal (React)"]
    DB -->|"tape.json"| D["Public site<br/>(GitHub Pages)<br/>an hourly job adds<br/>new releases"]
    D ~~~ gap["#8195;#8195;#8195;#8195;#8195;#8195;#8195;#8195;#8195;#8195;"]
    style gap fill:none,stroke:none
    %% gap: GitHub draws its zoom buttons over the bottom right corner
```

Infosys, Wipro, HDFC Bank, ICICI Bank and Dr. Reddy's also trade in New York, so their news reaches the SEC too
(Form 6-K), often a day or more after India's exchanges have it. Those exchanges forbid automated collection. These
five get no raised or lowered calls: the rule was never tested on them.

**Accounts** (Google sign-in, to carry a watchlist between devices) are built but not switched on:
[how to, and what protects people](docs/accounts-setup.md).

## Results so far

| Measure | Value | n | Where |
|---|---|---|---|
| Held-out retrieval recall@5 (scored once) | **0.62** [0.49, 0.76] | 45 | notebook 03 |
| Held-out MRR / nDCG@10 | 0.43 / 0.57 | 45 | notebook 03 |
| Dev recall@5, Phase 1 baseline → frozen config | 0.43 → 0.54 | 50 | notebooks 02, 03 |
| Target | 0.85 | | PRD |
| Held-out citation precision (quotes found in the cited passage), qwen2.5:7b local | **0.87** (46/53 quotes) | 55 | notebook 03 |
| Answered (answerable) / refused (can't-answer) | 0.84 (38/45) / **1.00** (10/10) | 45 / 10 | notebook 03 |
| Median answer latency, M4 in Low Power Mode | 76 s (target 10 s) | 55 | notebook 03 |
| Uncached answer, model kept loaded (spot check) | 64 s | 1 | ask page |
| Faithfulness (claims supported by their quotes), hand-graded | **0.88** [0.78, 0.96] (target 0.90) | 49 | grading page |
| Answer correctness, hand-graded | **0.67** [0.55, 0.80] (target 0.80) | 55 | grading page |
| Version 2 (gemma4:12b, points at lines) correctness, new questions, graded blind | **0.84** [0.73, 0.93] | 55 | [04_graded.csv](reports/04_graded.csv) |
| Version 1 on the same new questions | 0.75 [0.62, 0.85] | 55 | same |
| Version 2 minus version 1 | +0.09 [-0.04, +0.22]: not proven | 55 | same |
| Guidance label agreement with one non-expert's hand labels, held-out, qwen2.5:7b local | **0.63** [0.51, 0.75] | 57 | `signaldesk guidance-eval` |
| **Event study, primary test:** mean 20-day return minus SPY after "raised" guidance | **-0.05%** [-0.84%, 0.75%] | 509 | notebook 05 |

The rows above version 2 are version 1. In the comparison, one non-expert graded all 110 answers without knowing
which version wrote each. Before the versions were revealed, Claude pointed out four likely slips and the grader
agreed to all four; as first graded (one blank counted wrong) it was 45 against 43 right. Version 2 is also slower
(median 106 s against 86 s) and answered 1 of the 10 questions the filings can't answer; version 1 refused all 10.

### Do stocks drift after a company changes its forecast?

![Mean abnormal return by guidance label at 1, 5 and 20 trading days](reports/05_event_study.png)

Not measurably, on this data. The test was fixed before any return was computed: a random 15% of S&P 500
earnings releases from 2019-2025 (1,749 releases, 446 companies, index leavers included), bought at the
first open after publication. After "raised", the 20-day interval covers zero.

The other rows are exploratory. One of the 18 intervals misses zero ("lowered", 1 day: +0.89% [0.32, 1.47]),
which is about what chance alone would give, and it is gone by day 5.

Limits: labels are imperfect (0.63 agreement, and "lowered" is unproven), which pulls differences between
groups towards zero; companies without prices yet are not in the sample; the jump before the first open is
not measured. Full table: [reports/05_event_study.csv](reports/05_event_study.csv).

The frozen pipeline: 512-token section-aware chunks, bge-small embeddings, hybrid search fused with RRF,
"latest filing" filtering when the question asks for it, then bge-reranker-base over 50 candidates.

## What's interesting here

- **Point-in-time by construction.** Every row carries `published_at`, the SEC acceptance time
  taken from the filing index page. Every retrieval is filtered by it, so a backtest can't read its
  own future. Notebook 01 audits the timestamps, including whether the submissions feed's
  `acceptanceDateTime` is really UTC.
- **Gold labels are quotes, not chunk ids**, so 256- and 512-token chunkers are scored against the
  same truth.
- **One Postgres for everything.** pgvector holds two embedding models side by side in one
  dimensionless column, each with its own partial HNSW index on a cast expression.
- **The Go/Python split follows a real boundary.** Go does the rate-limited, retrying,
  network-bound ingestion; Python does parsing, ML and statistics.
- **Every number has n and a CI.** The held-out split is touched once.

## Layout

```
ingest/      Go: EDGAR client (≤8 req/s, retries, Retry-After), filing selection, raw store
ingest/cmd/api  Go: board data, ask page, grading page; forwards questions to the worker
board/       React: landing page and its 3D model, and the terminal; one build for the app, one for the public site
src/signaldesk/
  parse.py       HTML → text (tables kept as rows) → Item sections (TOC-aware)
  chunk.py       paragraph-aware and fixed-window chunkers; chunks are exact substrings
  embed.py       bge-small / bge-base, local on Apple Silicon (MPS)
  retrieval.py   vector (HNSW), keyword (full text), RRF; as-of and latest-filing filters
  search.py      the full pipeline: filter → hybrid → RRF → cross-encoder rerank
  answer.py      answers from retrieved passages only, as JSON claims with quotes
  verify.py      hand-written quote verifier; unverified claims are dropped, not shown
  passages.py    a passage as numbered lines, with table rows written out with their column names
  llm.py         cached model calls: local Ollama (qwen2.5:7b for labels, gemma4:12b for answers) or Claude (budgeted, refusal fallback)
  evaluation.py  quote-span gold, recall@k / MRR / nDCG, bootstrap CIs
  guidance.py    guidance direction (raised, lowered, ...) from releases, with a checked quote
  clarity.py     live labels: clear wording and the model must agree, else "not sure"
  tape.py        every labelled release and recent event in one file, which is all the public site needs
  prices.py      daily adjusted prices from Tiingo, within the free tier's limits
  event_study.py abnormal returns from the first tradable open; month-resampled CIs
  pipeline.py    idempotent parse → chunk → embed batches
  worker.py      localhost answer worker for the Go API; keeps models loaded between questions
  cli.py         `signaldesk …`
db/migrations/ SQL schema
notebooks/     jupytext sources (01 data audit, 02 chunking & embeddings, …)
eval/          tickers, labelled questions
reports/       exported tables and figures cited by the write-up
docs/PRD.md    requirements, phases and gates
```

## Run it

Prerequisites: Docker, Go 1.25, Node 24, [uv](https://docs.astral.sh/uv/).

```bash
cp .env.example .env        # set SEC_USER_AGENT; SIGNALDESK_LLM=ollama (free, local) or ANTHROPIC_API_KEY for `ask`
make up                     # Postgres + pgvector, migrations
make test                   # Go, board and Python tests (first run downloads bge tokenizer/models)
make ingest-dry             # what the dev slice would fetch
make ingest-dev             # ~50 filings from 10 companies → data/raw + documents table
make index                  # parse → 3 chunkers → 2 embedders
uv run signaldesk search "Did management lower guidance?" --ticker NKE
uv run signaldesk ask "What revenue outlook did Delta give for the next quarter?" --ticker DAL
make notebooks              # executes notebooks into reports/
```

### Ask page and grading page

```bash
ollama serve                # if it isn't already running (once: ollama pull qwen2.5:7b, and gemma4:12b for Ask)
make worker                 # terminal 1: answer worker on 127.0.0.1:8001 (loads models once)
make api                    # terminal 2: http://127.0.0.1:8080 (site), http://127.0.0.1:8079/grade (private)
make grades                 # faithfulness / correctness with 95% CIs from the graded sheet
```

The grading page writes your grades and notes into `reports/04_answers_for_grading.csv`, or another sheet with
`-grading`. Both servers listen on localhost only.

### Phase 3: study universe and guidance labels

```bash
make universe               # S&P 500 members 2019-2025, leavers included, with CIKs
make ingest-universe        # every earnings release since 2019 (~19k, a few hours)
make api                    # http://127.0.0.1:8079/label (private): hand-label 100 releases
uv run signaldesk guidance-eval --split dev  # agreement with the hand labels
make prices                 # daily prices from Tiingo (TIINGO_API_KEY in .env; free tier: 500 companies a month)
uv run signaldesk guidance --share 0.15  # label the study sample with the local model (~10 hours; resumes)
uv run jupytext --to ipynb --execute --output reports/05_guidance_event_study.ipynb notebooks/05_guidance_event_study.py
```

### Signal Desk Live

```bash
make watch                  # follow the SEC's feed; store new S&P 500 earnings releases, announcements and insider trades (safe to kill)
make watch-labels           # beside it: label each one raised, lowered or not sure, with the quote
make season-label           # once: label every S&P 500 release since January 2026 (a few hours; resumes)
make api                    # http://127.0.0.1:8080/terminal (React; needs Node 24)
make demo-data demo         # save the tape (with `make api` running) and build the public site into board/dist
make watch-report           # seconds behind the SEC, and what the queue holds
```

The public site has no server. `.github/workflows/pages.yml` runs every hour: it starts from the tape already
online, asks the SEC what is new, labels that with the same rules and model, and publishes the longer tape.
It needs a repository secret `SEC_USER_AGENT` (`Name email`); without it the site only changes on a push.
GitHub switches the hourly run off after 60 days without activity in the repository, and the site then goes stale
quietly. Check that it is still on (Actions > site) at every milestone, such as before the test of 31 March 2027;
"Enable workflow" there turns it back on.

The feed only goes back a day or two, so after downtime the watcher also asks the SEC for each company's own
list. `TestWatcherSurvivesBeingKilled` force-kills it repeatedly against a fake SEC and checks that every
filing is stored exactly once.

An alert says "raised" or "lowered" only when plain rules find the release saying so in clear words or numbers,
nothing else in the release moves a forecast the other way, **and** the local model agrees. Otherwise it says "not
sure" (`clarity.py`). The first version was right on 88 of 100 "raised" and 12 of 14 "lowered" alerts from 2026, short
of the 90% target. The second fixes the kinds of mistake it made and is untested until releases from January 2027.

## Data and terms

Filings come from SEC EDGAR under its fair-access policy: a declared User-Agent and at most 10
requests per second (we cap at 8). Raw files are cached locally and not redistributed.
