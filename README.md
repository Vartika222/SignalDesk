# Signal Desk

Cited, point-in-time signals from SEC filings, with honest evaluation.

> From **N** filings I extracted **M** signals and proposed **K** rules; **J** survived correction
> for multiple testing. *(Filled in at Phase 5.)*

Research only. Not investment advice.

**Status:** Phase 2 (cited answers) built, with an ask page and a grading page; faithfulness 0.88 and correctness 0.67 hand-graded on held-out, both below target. Plan, gates and findings log: [docs/PRD.md](docs/PRD.md).

![Asking a question: the answer, its verified quote, and the filing passage it came from](docs/img/ask-demo.gif)

*The ask page (Go API → Python answer worker → local qwen2.5:7b). Answers shown are cached held-out runs;
a fresh question takes about a minute on a laptop.*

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
ingest/cmd/api  Go: ask page, grading page, input validation; forwards questions to the worker
src/signaldesk/
  parse.py       HTML → text (tables kept as rows) → Item sections (TOC-aware)
  chunk.py       paragraph-aware and fixed-window chunkers; chunks are exact substrings
  embed.py       bge-small / bge-base, local on Apple Silicon (MPS)
  retrieval.py   vector (HNSW), keyword (full text), RRF; as-of and latest-filing filters
  search.py      the full pipeline: filter → hybrid → RRF → cross-encoder rerank
  answer.py      answers from retrieved passages only, as JSON claims with quotes
  verify.py      hand-written quote verifier; unverified claims are dropped, not shown
  llm.py         cached model calls: local Ollama (qwen2.5:7b) or Claude (budgeted, refusal fallback)
  evaluation.py  quote-span gold, recall@k / MRR / nDCG, bootstrap CIs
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

Prerequisites: Docker, Go 1.25, [uv](https://docs.astral.sh/uv/).

```bash
cp .env.example .env        # set SEC_USER_AGENT; SIGNALDESK_LLM=ollama (free, local) or ANTHROPIC_API_KEY for `ask`
make up                     # Postgres + pgvector, migrations
make test                   # Go + Python tests (first run downloads bge tokenizer/models)
make ingest-dry             # what the dev slice would fetch
make ingest-dev             # ~50 filings from 10 companies → data/raw + documents table
make index                  # parse → 3 chunkers → 2 embedders
uv run signaldesk search "Did management lower guidance?" --ticker NKE
uv run signaldesk ask "What revenue outlook did Delta give for the next quarter?" --ticker DAL
make notebooks              # executes notebooks into reports/
```

### Ask page and grading page

```bash
ollama serve                # if it isn't already running (ollama pull qwen2.5:7b once)
make worker                 # terminal 1: answer worker on 127.0.0.1:8001 (loads models once)
make api                    # terminal 2: http://127.0.0.1:8080 (ask) and http://127.0.0.1:8080/grade
make grades                 # faithfulness / correctness with 95% CIs from the graded sheet
```

The grading page writes your grades into `reports/03_answers_for_grading.csv` (only the `faithful`
and `correct` columns). Both servers listen on localhost only.

### Phase 3: study universe and guidance labels

```bash
make universe               # S&P 500 members 2019-2025, leavers included, with CIKs
make ingest-universe        # every earnings release since 2019 (~19k, a few hours)
make api                    # http://127.0.0.1:8080/label: hand-label 100 releases
uv run signaldesk guidance  # label every release with the local model (slow: see PRD findings)
```

## Data and terms

Filings come from SEC EDGAR under its fair-access policy: a declared User-Agent and at most 10
requests per second (we cap at 8). Raw files are cached locally and not redistributed.
