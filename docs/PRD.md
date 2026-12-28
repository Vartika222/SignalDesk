# Signal Desk — PRD v2

> **New direction, 24 Dec 2026: Signal Desk Live.** When an S&P 500 company files its earnings, followers
> get an alert within a minute, then a label backed by an exact quote. This replaces Phases 4–6 below
> (sandbox, skeptic, agents, fine-tuning), which are dropped. Phases 0–3 are done and stay as written.

## Signal Desk Live

| Stage | Build | Done when |
|---|---|---|
| **1. Catch filings** (built; delay not yet measured in earnings season) | Go watcher, Postgres queue, retries, daily double-check | Killing it mid-run loses nothing and stores nothing twice |
| **2. Read them** (built; first version failed its test, second is tested January to March 2027) | Clear-wording rules plus the model label; doubtful ones become "Not sure" | Every label shown has a real quote and an SEC link |
| **3. Show them** (built; not yet shown to a stranger) | React board, company page, replay mode | A stranger understands it in 10 seconds |
| **4. Prove and ship** | Replay the busiest earnings day; public replay demo from saved results; video; diagram | Measured speed and accuracy in the README; one link to try |
| **5. Alert people** (watchlist and browser alerts built; login and email not) | Watchlist kept in the browser, notifications while a tab is open | Only followers are alerted, once per update |

**Targets (goals, not results).** First alert under 60 s for 95% of filings, counted from the SEC's
acceptance time, the only timestamp it gives. Label under 5 min for 95%. "Raised" and "lowered" at least 90%
correct. No lost filings.

**What an alert says.** "Raised" or "lowered" only when two things agree: plain rules find the release
saying so in clear words or numbers with nothing saying the opposite, and the local model gives the same label.
The quote shown is the sentence the rules found. Everything else is "not sure" (`clarity.py`, frozen as live-v1).

**Accuracy test, fixed on 24 Dec 2026 before any result was read** (`alert_test.py`):
- **Main set:** 2026 releases from today's S&P 500, which the rules and the prompt were not built on. Up to 100
  "raised" alerts at random and every "lowered" alert.
- **Extra "lowered" set:** 2026 alone will have too few, so up to 75 more come from 2019-2025 releases never used
  before. They are different releases from the same years the rules were built on, so they are reported separately.
- 40 "not sure" releases are mixed in, so the readers cannot assume every release changed its forecast.
- Two AI readers label each release separately without seeing the alert. The owner settles disagreements and checks
  a random 10 they agree on. Readers see the start of the release and its forecast wording, not the whole release.
- **Pass:** at least 90% of "raised" and of "lowered" alerts correct in the main set, with n and a 95% interval.
  Agreement between AI readers is not proof, and the write-up says so. The rules do not change after this.

**Result: live-v1 failed** (24 Dec 2026, findings log). **live-v2's test, fixed on 24 Dec 2026 before any of its
releases exist:**
- **Set:** releases the watcher stores for the followed companies, accepted by the SEC from 1 January to 31 March
  2027. 100 "raised" alerts at random (all, if fewer), every "lowered" alert up to 100, and 40 "not sure".
- Same two blind readers, same owner check, same pass mark: at least 90% of "raised" and of "lowered" correct, with n
  and a 95% interval. Under 30 "lowered" alerts, that half is reported as too few to judge.
- live-v2 does not change during the test. Until it passes, nothing claims 90%.

**Not building:** Kafka, Kubernetes, trading agents, buy/sell advice, a mobile app, more chatbot features.

**Known limits.** Companies often publish earnings on a newswire before filing, so this does not beat the
news. Live delays hold only while the machine is awake; after downtime nothing is lost, but it is late. The
S&P 500 list is a snapshot: refresh it with `signaldesk universe-current`.

---

# The original plan (v1.1)

Revised 6 Nov 2026 · owner: Vartika

Signal Desk turns SEC filings into cited, searchable signals, lets agents propose trading rules on
those signals, and lets a skeptic try to break them. The headline result is one sentence:

> From **N** filings I extracted **M** signals and proposed **K** rules; **J** survived correction for
> multiple testing.

J is expected to be small. Reporting that honestly is the point.

Research only: no live trading, no order execution, no investment advice.

---

## What changed from v1.0 (and why)

| # | Problem in v1.0 | Fix in v1.1 |
|---|---|---|
| 1 | ~50 filings cannot yield ≥30 events per signal type, so the event study was underpowered by design | Two data scales: a **dev slice** (~50 docs, 10 companies) for Phases 1–2, and a **study universe** (every 8-K Item 2.02 earnings release from a few hundred companies over several years — thousands of events) for Phase 3 onward |
| 2 | Market undecided | **US / SEC EDGAR**: free official API, published fair-access policy, and an acceptance timestamp on every filing |
| 3 | Go layer had no job beyond "I want Go" | Go owns **ingestion** (rate-limited, retrying, long-running, network-bound — must never block analysis) and later the **API**. Python owns parsing, ML and statistics. The queue is a Postgres table (`FOR UPDATE SKIP LOCKED`), not Redis/NATS — one less moving part at this scale |
| 4 | Skeptic was LLM-only, so a "100% catch rate" could be luck | Skeptic = **deterministic checks first** (timestamp audit, costs and delay declared, delisted names present, rules-tried counter) + an LLM review layer. Each layer's catch rate is reported separately |
| 5 | Gold labels were chunk IDs, which change when chunk size changes | Gold labels are **quote spans in the source document**. A chunk is relevant if it contains the gold quote, so 256- vs 512-token chunks are compared fairly |
| 6 | Free price data silently drops delisted companies | Named as a known bias. The universe is defined by *who filed*, not by today's index membership. Coverage of delisted names is measured in notebook 01 and stated in the write-up |
| 7 | 100 questions alone cannot train a reranker | The fine-tune uses **synthetic queries** generated from chunks, with a leakage guard that excludes every held-out document. Moved to an optional stretch phase |
| 8 | ±0.1 uncertainty on recall@5 with ~50 held-out questions was not mentioned | Every metric is reported with a bootstrap 95% CI and n |
| 9 | Verifier proved a quote *exists*, not that it *supports* the claim | Two separate measures: **citation precision** (automatic, verbatim) and **faithfulness** (hand-graded) |
| 10 | Nothing for a reviewer to look at in 2 minutes | Each ship point produces a README with a headline table, a GIF of a cited answer, and the graveyard |
| 11 | When an after-hours filing becomes tradable was undefined | **Tradable rule:** an event can be acted on only at the first market *open strictly after* `published_at`. Never the same bar |

---

## Goals

1. Ingest SEC filings and answer questions about them with citations that quote the source verbatim.
2. Extract structured signals (guidance direction first; later new risk language and tone shift), each
   with its exact quote and the time the document became public.
3. Let agents propose and backtest rules on those signals inside a sandbox, and report how many survive
   correction for multiple testing.
4. Ship notebooks that reproduce every number in the write-up from a versioned data snapshot.

## Non-goals (v1)

Live trading, order execution, advice. Intraday data. Redistributing paid data. A general chatbot: the
system answers only from the filings it holds.

## Users

- **Primary:** the researcher (you).
- **Secondary:** a reviewer (interviewer or recruiter) who wants to check the work in about 2 minutes
  and reproduce any number in about 20.

## Success metrics

Targets are starting hypotheses; revise them after the first labelled run. Every number is reported with n
and a 95% CI.

| Metric | Target | How measured |
|---|---|---|
| Retrieval recall@5 | ≥ 0.85 | 100 hand-labelled questions with gold quote spans (50 dev / 50 held-out) |
| Citation precision | ≥ 0.95 | Share of cited quotes found verbatim (after whitespace normalisation) in the cited chunk |
| Faithfulness | ≥ 0.90 | Hand-graded: is each kept claim supported by its quote? |
| Answer correctness | ≥ 0.80 | Hand-graded on the same questions |
| Extraction accuracy | ≥ 0.90 | 100 hand-labelled signals, per signal type |
| Skeptic catch rate | 100% of planted flaws, **deterministic layer alone** | Planted lookahead, missing costs, survivorship, and p-hacking rules |
| Answer latency | median < 10 s | Over the question set |

---

## Data sources

| Need | Source | Notes |
|---|---|---|
| Company list | `sec.gov/files/company_tickers.json` | CIK ↔ ticker map |
| Filing metadata | `data.sec.gov/submissions/CIK##########.json` | form, items, accession, `acceptanceDateTime` |
| Documents | `sec.gov/Archives/edgar/data/...` | 10-K and 10-Q primary documents; EX-99.1 press release for 8-K Item 2.02 |
| Acceptance time | filing `-index.htm` "Accepted" field (US Eastern) | Cross-checked against the JSON in notebook 01 |
| Daily prices | **Open question, resolved in Phase 3** | Must have split/dividend adjustment and acceptable terms; delisted coverage measured |

**SEC fair access:** at most 10 requests per second (the ingester caps at 8), and a declared
`User-Agent` with a contact email set by the operator in `SEC_USER_AGENT`. The ingester refuses to run
without it.

### Point-in-time rules

- `published_at` is the EDGAR acceptance time, stored in UTC.
- Nothing derived from a document is visible to retrieval or to a backtest before its `published_at`.
- An event is tradable at the first market open strictly after `published_at`.
- Every backtest applies transaction costs and a delay. The skeptic fails any rule that doesn't state them.
- Every rule tried is recorded, and every reported result is corrected for the number tried.

---

## Architecture

```
            ┌──────────────┐   raw files + metadata   ┌───────────────────────────────┐
 EDGAR ───► │ Go ingester  │ ───────────────────────► │ Postgres 17 + pgvector        │
            │ rate-limited │                          │ documents, sections, chunks,  │
            └──────────────┘                          │ embeddings, signals, prices,  │
                                                      │ runs, rules                   │
            ┌──────────────┐  parse/chunk/embed       └──────┬─────────────┬──────────┘
            │ Python       │ ◄───────────────────────────────┘             │
            │ workers      │ ───── signals (verified) ─────────────────────┤
            └──────────────┘                                               │
            ┌──────────────┐  hybrid retrieval (as-of filtered)            │
 question ► │ RAG answerer │ ◄─────────────────────────────────────────────┤
            └──────────────┘                                               │
            ┌──────────────┐  rules → Docker sandbox → stats → skeptic     │
 agents ──► │ agent graph  │ ◄─────────────────────────────────────────────┘
            └──────────────┘
```

### RAG pipeline (each stage has one decision tested in a notebook)

| Stage | Decision to test |
|---|---|
| Fetch | De-duplication by content hash; acceptance-time source of truth |
| Parse | Rule-based Item sectioning (TOC-aware) vs fixed text; tables kept as pipe rows |
| Chunk | 256 vs 512 tokens; section-aware vs fixed windows; contextual header (company · form · section) |
| Embed | `bge-small-en-v1.5` (384-d) vs `bge-base-en-v1.5` (768-d), local on Apple Silicon |
| Index | HNSW vs exact search; one partial HNSW index per embedding model |
| Retrieve | Vector-only vs keyword-only vs hybrid (RRF); candidate count |
| Rerank + generate | With/without cross-encoder; local LLM (qwen2.5:7b via Ollama) with a no-outside-knowledge prompt |
| Verify | Exact vs normalised match. A failed claim is dropped; if none survive, the answer says the filings don't answer the question |

Filing text is untrusted data. Prompts mark it as quoted material, and no agent action depends on it.

### Data model

| Table | Key fields | Purpose |
|---|---|---|
| `companies` | cik, ticker, name | Universe as it filed, not today's index membership |
| `documents` | accession_no, form, doc_kind, source_url, accepted_at, published_at, filed_date, content_hash, raw_path | One row per fetched document |
| `sections` | document_id, section, ordinal, text | Parsed sections; gold quotes live here |
| `chunks` | document_id, chunker, section, ordinal, text, token_count, char_start, char_end, published_at, tsv | Passages with offsets back into the section |
| `embeddings` | chunk_id, model, vector | One row per chunk per model |
| `runs` | pipeline_config, git_sha, metrics_json | Every experiment |
| `signals`, `prices`, `rules`, `backtests` | as in v1.0 | Added in Phases 3–4 |

---

## Agents and guardrails (Phases 4–5)

| Agent | Tools | Output | Rule it cannot break |
|---|---|---|---|
| Extractor | Read one chunk | Signal + quote | No quote, no signal |
| Verifier | Chunk + claim | pass / fail / unconfirmed | Unconfirmed never enters the store as fact |
| Hypothesis | Query the signal store (never prices) | Rule + rationale | Rationale saved before any data is touched |
| Coder | Write one backtest script | Script | Runs only in the sandbox |
| Skeptic | Rule, script, results, audit log | Verdict + reasons | Deterministic checks run first and can't be overruled by the LLM layer |
| Reporter | Verdicts | Dossier per survivor + graveyard | Failures get the same prominence as successes |

**Orchestration:** LangGraph. **Hand-written** (must be trusted): verifier, sandbox runner, statistics,
deterministic skeptic checks.

**Sandbox:** Docker with `--network none`, read-only root, a tmpfs scratch directory, no secrets, CPU,
memory, PID and time limits.

**Budgets:** caps on model calls and cost per run and per day, a step limit, and a kill switch. A run that
hits a limit stops and says so.

---

## Phases and gates

Each phase ends in something demoable. The next one starts only when the gate is met.
🚢 marks a **ship point**: the project is presentable on a resume if you stop there.

| Phase | Build | Notebooks | Gate |
|---|---|---|---|
| **0. Foundations** | Repo, Postgres + pgvector, migrations, CI, source terms documented | — | `make up && make test` green; terms checked |
| **1. Ingest and index (dev slice)** | Go ingester (~50 docs, 10 companies); parse, chunk ×3 configs, embed ×2 models, HNSW + full-text index; labelling CLI; **you** label 30 dev questions | 01, 02 | Publication-time audit passes; every chunk traces to a raw file; 2 chunk sizes × 2 embedders compared on dev questions |
| **2. Cited answers** 🚢 | Hybrid retrieval (RRF), cross-encoder rerank, local LLM generation (Ollama), verifier, refusal path; 100 questions (50/50); Go API + minimal ask page | 03 | recall@5, citation precision and faithfulness measured once on held-out, with CIs, and written down; README + GIF |
| **3. Scale and signals** 🚢 | Study universe ingestion; guidance-direction extractor + verifier; 100 hand-labelled signals; price cache; hand-written event study | 05, 06 | Extraction accuracy with CI; event study table and chart with n ≥ 30 per bucket, or an explicit "insufficient n" |
| **4. Sandbox and skeptic** | Docker sandbox, walk-forward splits, deflated Sharpe, Holm / BH correction, deterministic checks + LLM layer, planted-flaw suite | 07 (part 1) | Every planted flaw rejected by the deterministic layer alone |
| **5. Agents** 🚢 | Hypothesis + coder agents in LangGraph, budgets, kill switch, reporter | 07 (part 2) | 100 rules end to end without manual help; headline sentence filled in |
| **6. Stretch: fine-tune** | Reranker fine-tune on synthetic queries with a held-out leakage guard | 04 | Controlled comparison on held-out, published even if it loses |

## Honest-evaluation rules

- Dev / held-out split; held-out is touched once.
- Label before seeing model output. `labelled_by` is recorded on every label.
- n and a 95% CI beside every number. No claims from fewer than about 30 events.
- Notebooks show failure examples, not just averages.
- Cost and latency are tracked per run.
- Smoke-test questions written by the assistant are **never** used for reported metrics.

## Tech stack

| Concern | Choice |
|---|---|
| Ingestion, API | Go 1.25, pgx |
| Workers, ML, stats | Python 3.12 (uv), sentence-transformers on MPS, pandas / scipy / statsmodels, PyTorch |
| Store and queue | Postgres 17 + pgvector (Docker) |
| LLM | Local qwen2.5:7b via Ollama (`SIGNALDESK_LLM=ollama`, no API key needed); the Claude API stays as an optional backend. Every call is cached in Postgres; paid calls are budgeted |
| Notebooks | Jupytext percent `.py` files as the source of truth, executed to `.ipynb` / `reports/` |
| Tests, CI | pytest, `go test`, GitHub Actions with a pgvector service container |

## Risks

| Risk | Mitigation |
|---|---|
| EDGAR throttling | 8 req/s cap, backoff honours `Retry-After`, every raw response cached on disk |
| HTML parsing errors corrupt chunks | Raw file kept per document; section coverage and a hand-check sample in notebook 01 |
| Weak labels | Gold = quote spans, validated verbatim against sections; label before seeing outputs |
| Underpowered event study | Study universe in Phase 3; n stated; "insufficient n" is a valid result |
| Survivorship in prices | Universe from filers; delisted coverage measured and stated |
| Sandbox escape | No network, read-only fs, limits, no secrets |
| Model costs | Per-run and per-day caps; caching |
| Mistaken for advice | Every output labelled research |

## Findings log

What real data changed, in order. Each entry names the evidence.

| Date | Finding | Evidence | Consequence |
|---|---|---|---|
| 7 Nov 2026 | Submissions-JSON `acceptanceDateTime` is true UTC; it matches the index page to the second | Notebook 01, 49/49 filings | Kept the index page as the source of truth; the check stays as a regression test |
| 7 Nov 2026 | Most filings arrive outside market hours (8-Ks: 12 pre-market, 8 after close, 0 during the session) | Notebook 01 | Confirms the "first open strictly after `published_at`" rule matters |
| 7 Nov 2026 | XOM now maps to a new CIK (0002115436) with no 10-K yet; one 10-Q still carries the old CIK's accession prefix | Ingester dry run | **Phase 3:** the universe needs a CIK history per company, not today's ticker map |
| 7 Nov 2026 | Parser v1 marked every required section "found" while mislabelling DAL (TOC line as MD&A) and dropping text | Notebook 01 hand-check | Added size checks. v2/v3: TOC detection, first occurrence after the TOC, body-derived Part II, unlabelled text kept |
| 7 Nov 2026 | v2 broke PFE (bare "Item 1." TOC lines); the new size check caught it | Notebook 01 | v3 extends the TOC through bare headings; regression tests for DAL, PFE and JPM layouts |
| 7 Nov 2026 | JPM files cross-reference 10-Ks and 10-Qs; MD&A is not under an Item heading | Notebook 01 | Known limitation: text kept (`unlabelled` / `exhibits`), section filters miss it. Title-based parser to be measured in Phase 3 |
| 7 Nov 2026 | Many 10-Q Risk Factors just say "no material changes" | Notebook 01 (12 of 18) | **Phase 3:** "new risk language" must diff against the latest 10-K |
| 9 Nov 2026 | An autocommit bug rolled back every interrupted batch job (~33k embeddings lost twice) | Postgres showed `idle in transaction` with savepoints | Connections autocommit; a test checks a batch is visible to another connection before the writer closes |
| 9 Nov 2026 | First real retrieval score: recall@5 0.42 on 30 dev questions | Notebook 02 | Phase 2 starts with failure analysis instead of guessing |
| 9 Nov 2026 | Most misses are ranking, not recall: the gold passage usually sits at rank 9–55. Short press releases are outnumbered by long 10-K/10-Q passages with the same vocabulary | Per-question rank analysis | Rerank 50 candidates, not 20; give the reranker the company · form · section · date header |
| 9 Nov 2026 | "Latest"-aware filtering helps only a little (+0.02 to +0.04) | Notebook 03 stage A | Kept, as `recency=auto` |
| 9 Nov 2026 | Companies rename segments: Microsoft (Intelligent Cloud → Agents and Infra), Caterpillar (Energy & Transportation → Power & Energy) | Labelling | Kept as hard cases in dev/held-out; Phase 3 needs a name map for segment-level signals |
| 9 Nov 2026 | Reranking 50 candidates costs 3.2 s (bge-reranker-base, fp16) vs 10 s (bge-reranker-v2-m3) on an M4 | Timing check | v2-m3 can't meet the 10 s answer budget; it is measured on dev but only chosen if it wins clearly |
| 9 Nov 2026 | Five held-out answers live only in tables whose labels the parser loses | Labelling | Excluded with reasons, not rewritten; table-aware parsing is a Phase 3 item |
| 9 Nov 2026 | Hybrid beats vector-only and keyword-only on dev (mean recall@5 0.38 vs 0.34 vs 0.22 across settings). Reranking adds about +0.07 on the best setting | Notebook 03 stages A–B | Frozen: sec512 · bge-small · hybrid · recency=auto · rerank[base]@50 |
| 9 Nov 2026 | **Held-out recall@5 = 0.62 [0.49, 0.76], n=45** (lenient 0.64; MRR 0.43). Below the 0.85 target | Notebook 03, scored once, commit c028d78 | Phase 2 retrieval gate measured and written down; target not met. Misses cluster in table rows, renamed segments and generic risk-factor wording |
| 9 Nov 2026 | Reranked retrieval takes ~5.8 s per question on an M4, leaving ~4 s for generation inside the 10 s budget | Notebook 03 timings | Answer latency must be measured once the API key is set; reranking 20 instead of 50 is the fallback |
| 9 Nov 2026 | Cited answers not yet scored: no Anthropic credential on this machine | — | Resolved 13 Nov: answers now come from a local Ollama model (entry below) |
| 13 Nov 2026 | Repo audit: an unknown ticker searched every company; the answer text could restate a dropped claim; a model refusal crashed batch runs; a parser bump would leave old passages searchable; dev/held-out questions had no `as_of`, so a new download would change "latest" results | Code audit | All fixed with a test each. Every question without `as_of` is pinned to its labelling date (2026-11-09; newest filing in the DB is 2026-11-04, so held-out results are unchanged by construction and were not re-scored) |
| 13 Nov 2026 | **Cited answers on held-out with local qwen2.5:7b (Ollama): citation precision 0.87 (46/53 quotes), answered 0.84 (38/45), refused 1.00 (10/10 can't-answer); median latency 76 s** | Notebook 03 | Refusal behaviour meets the gate; latency misses the 10 s budget by ~8x (Low Power Mode throttles the GPU to ~7 tokens/s). Faithfulness/correctness need human grading |
| 1 Dec 2026 | Go API + ask page + grading page built. An uncached answer takes 64 s with the model kept loaded (115 s cold), still in Low Power Mode | Ask page spot check, n=2 | The worker now preloads the model and Ollama keeps it for 30 min. The 10 s budget needs faster hardware/power settings or fewer passages (would need a dev re-run) |
| 19 Dec 2026 | **Hand-graded held-out answers: faithfulness 0.88 [0.78, 0.96] (n=49, N/A excluded), correctness 0.67 [0.55, 0.80] (n=55)**. Both below target (0.90 / 0.80) | Grading page, `make grades` | Of 18 wrong: 7 are answerable questions the verifier refused (no quote survived), 11 are wrong answers (27/38 answered are correct). 5 of 38 answers make an unsupported claim. Retrieval recall (0.62) is the first lever; refusals were all correct (10/10) |
| 20 Dec 2026 | Study universe: S&P 500 2019–2025 rebuilt from Wikipedia's change log (revisions pinned in `eval/universe/*.sources.json`): 634 stays, 617 companies with a CIK, 149 stays by companies no longer in the index. Each leaver's CIK is checked against its EDGAR earnings releases | `signaldesk universe`, 52-company pilot | Not downloadable: First Republic and Signature Bank (filed with the FDIC); 4 stays of ≤6 weeks had no release. Pilot: 1,579/1,612 releases stored; 32 (2%) 8-K Item 2.02 filings have no EX-99 press release and are skipped. Membership on 1 Jan 2019 comes out at 507 tickers vs ~505 actual (cause not traced; small error accepted) |
| 20 Dec 2026 | **Full universe download: 19,106 earnings releases (16,783 dated 2019–2025) from 616 of 617 companies, 11 GB.** 253 filings (1.3%) skipped for having no EX-99 press release | `make ingest-universe`, `logs/ingest-universe.log` | Skips cluster in a few energy names (PXD 23, HAL 17, EQT 17, FANG 15), which put the release in the 8-K body; storing the body as a fallback would recover them. EchoStar (ECHO) got nothing for the same reason; the old DISH CIK is not in the list |
| 20 Dec 2026 | Guidance extractor v1 (qwen2.5:7b): 95% of releases have forecast wording, so nearly all reach the model; ~22 s per release in Low Power Mode (~13 s reading ~900 tokens, ~6 tokens/s writing) | 300-release passage check, 10 timed releases outside the label sample | All 16.8k releases from 2019–2025 would take ~4 days at this speed. Tune the prompt on the 40 dev labels first, then decide: shorter passages and quotes, Low Power Mode off, or a random subset sized for n ≥ 30 per bucket |
| 20 Dec 2026 | Price sources: Stooq's CSV downloads now sit behind a JavaScript bot check (not bypassed). Tiingo free tier: 500 unique symbols/month, 50 requests/hour, internal use only; the universe has 617 companies. yfinance is an unofficial Yahoo scraper and mostly lacks delisted names | Tried Stooq on AAPL, CELG, TWTR, SIVB; Tiingo pricing page | Decision pending: Tiingo free over two months, one month of Tiingo Power ($30), or yfinance with the survivorship gap measured and stated. Event-study code is built and tested on synthetic prices meanwhile |
| 22 Dec 2026 | **Guidance direction on held-out with local qwen2.5:7b (guidance-v2): agreement with hand labels 0.63 [0.51, 0.75], n=57** (0.63 [0.50, 0.76], n=54, without AI-helped labels; always guessing "raised" = 0.35). "Raised": precision 13/15, recall 13/20. "Lowered": precision 1/3, only 2 true cases | `signaldesk guidance-eval --split heldout`, scored once | Dev went from 19/38 (v1) to 25/38 (v2). Main miss: guidance read as "none" (13 of 21 misses). "Lowered" is unproven: too few cases. Labels are from one non-expert and contain visible slips (e.g. dev g-038 says "Increases ... Guidance", labelled lowered), so this is agreement, not accuracy. 5 of 100 unlabelled; 3 are filings published as images. Held-out misses have been read, so a v3 needs fresh held-out labels |
| 22 Dec 2026 | **Second reader (a separate Claude agent, blind to the hand labels and to each model answer) agrees with the hand labels on 62/95 = 0.65 [0.56, 0.75], kappa 0.54.** Held-out only: 38/57. Model vs second reader on held-out: 0.70 [0.58, 0.81], n=57; "raised" precision 10/15 | `eval/labels/guidance_second_reader.csv`, same rules, shuffled ids | The hand-label score of 0.63 stays the headline; no hand label was changed. Most common splits: raised vs issued (8), issued vs none (6). The agent saw the overall 0.63 and 0.35 figures partway through, but no per-release label. It is also an AI, so this is a second opinion, not ground truth |
| 23 Dec 2026 | **Event-study plan, written before any return was computed.** Events: a fixed random 15% of in-index 2019–2025 releases whose company has prices (~1,700; at the rates seen in the 95 labelled releases that gives about 70 "lowered" and 35 "withdrawn"). Return: stock minus SPY, from the first open strictly after publication, held 1, 5 and 20 trading days | `guidance.study_sample`, `event_study.py`; extractor frozen at guidance-v2 | **Primary test: mean 20-day abnormal return after "raised".** Everything else is exploratory. 95% CIs resample whole months, since releases cluster in earnings season. n < 30 reads "insufficient n". Not measured by design: the overnight jump before that first open, which cannot be traded. No change to labels, horizons or sample after seeing results |
| 23 Dec 2026 | **Event-study result. Primary test: mean 20-day abnormal return after "raised" is -0.05% [-0.84%, 0.75%], n=509: no drift detected.** All 1,749 sampled releases labelled (446 companies). Six labels have n ≥ 30 (raised 509, lowered 109, maintained 219, issued 278, withdrawn 44, none 588); "mixed" (n=2) reads "insufficient n" | Notebook 05, `reports/05_event_study.csv` and `.png`; both 20-day means for "raised" and "lowered" recomputed separately in SQL | **Phase 3 event-study gate met; the result is null.** Of 18 intervals, one misses zero ("lowered", 1 day, +0.89% [0.32, 1.47]), about what chance gives, and it is not a finding. Limits: label errors pull group differences towards zero; "withdrawn" falls in only 15 months; about 120 companies still await prices (monthly cap), so their releases are not in the sample; one release (DFS, acquired in 2025) has no 20-day return |
| 24 Dec 2026 | **Label speed is enough for the busiest day.** Replaying the arrival times of 313 past days with 20+ releases against measured model times (median 13 s, 95th percentile 23 s), the worst day's 95th-percentile wait is under 1 min, and about 3 min if the model were twice as slow | `llm_calls`, `documents`; one label at a time, download not included | No keyword rules needed for speed |
| 24 Dec 2026 | A simple wording rule ("raises … guidance") got 7 of 9 right and found 7 of 16 raises on the dev labels; the model got 14 of 16 right and found 14 | Dev labels only, small n | Dropped "fast rules first" from the plan; find another way to decide "Not sure" |
| 24 Dec 2026 | The SEC's feed of new 8-Ks holds only the newest ~500, about two quiet days | Paging it | After downtime the watcher checks each company's own list too |
| 24 Dec 2026 | **The "not sure" rule on development releases (2019-2025):** it publishes 248 of 501 model "raised" labels and 24 of 105 "lowered". Reading them, nearly all published ones looked right, while many of the "lowered" ones held back were not cuts (spending, debt, narrowed ranges, falls against last year) | One AI read-through while building the rule, not a measurement | Accuracy comes only from the test above. About half the raises and most cuts will say "not sure" |
| 24 Dec 2026 | **Postgres restarted itself twice under load.** It ran as PID 1 in its container, so it adopted health checks that timed out and took their exit code for a crashed backend. The watcher and live labeller reconnected and lost nothing; the test's batch job stopped at 427 of 1,988 releases | `docker logs`; one orphaned `exit 2` reproduces it on the old setup and not on the new one | `init: true` and a slower health check. The test resumed; since its 100 raised and 40 not-sure releases were already drawn, the model is now asked only about possible "lowered" ones, which leaves the sample unchanged |
| 24 Dec 2026 | **live-v1 misses the 90% mark; the owner settled the 7 open releases by accepting the suggested answers; the spot check of 10 is still open.** 2026: raised 88/100 correct (95% interval 80–93%), lowered 12/14 (60–96%). Older lowered, reported separately: 62/75 (73–90%). The one judgement call among the raised (Pfizer) moves it to 89 at most. Of 40 releases held back as not sure, 7 did have a clear raise or cut | `eval/labels/alerts.csv`; two blind AI readers, same answer on 225 of 229 | Most wrong "raised" alerts came from releases that raised one forecast and cut another. Wrong "lowered" alerts were mostly about costs, a quarter already over, or the reason for a write-down. Fix in a new version; these 229 releases are used up, so it needs a fresh test on releases filed from January 2027 |
| 24 Dec 2026 | **live-v2 fixes the mistakes live-v1 made.** It searches the whole release, including "prior / updated guidance" tables, for a forecast moving the other way, and ignores costs, quarters already over, earlier changes and reasons for write-downs. On the used-up test releases it keeps 87 of 88 right "raised" alerts and holds back 8 of 12 wrong ones; 2026 "lowered": 11 of 12 kept, both wrong ones held; older "lowered": 61 of 62 kept, all 13 wrong ones held | `clarity.py`; the 229 test releases and 1,874 from 2019-2025 | **Not an accuracy measurement:** the rule was built from these mistakes, so new releases will score lower. On the 2019-2025 releases it says "raised" 253 times (v1: 258) and "lowered" 86 (v1: 102). Real test: January to March 2027 |
| 26 Dec 2026 | **The board is built:** live list, company page and a replay of 29 October 2026, the busiest earnings day of 2026 (69 releases). It shows live-v2 labels only, never the version that failed | `board/`, `ingest/cmd/api/board.go` | The replay adds one filing a second in the SEC's order. Its labels were made afterwards, so it shows nothing about speed, and live-v2 was built knowing 2026 mistakes, so it shows nothing about accuracy |
| 26 Dec 2026 | **The public replay demo is one static page built from saved results,** so it needs no server, database or model and costs nothing to host | `board/demo/data.json`, `.github/workflows/pages.yml` | It leaves out the live board and the ask page, which need this laptop. The page says the results are saved and that accuracy is still being tested |
| 26 Dec 2026 | **Where the 18 wrong held-out answers went wrong.** In 9 the right passage was in the 5 the model was given: 5 answered wrongly, 4 quoted text the verifier could not find. In the other 9 search missed it, though for 5 of those it was ranked 6 to 10 | `reports/03_heldout_per_question.csv` joined with the grading sheet | Search and reading cost about the same. These 55 questions are now used up: any fix is tuned on dev and scored on new questions |
| 26 Dec 2026 | **The Ask page had been down since Postgres restarted on 24 Dec:** the worker kept the one database connection it opened at startup | Worker log; `test_each_question_gets_its_own_connection` | A connection per question |
| 28 Dec 2026 | **The app is now one terminal over every S&P 500 release since January 2026, and the public site can update itself.** The 69 reports of 29 October are one section of the landing page | `board/src/terminal.jsx`, `src/signaldesk/tape.py`, `.github/workflows/pages.yml` | A free hourly GitHub job starts from the tape already online, so it needs no server and no stored database. Rehearsed on an empty database: it found, stored and labelled the 2 releases held back from it. "Reporting next" is last year's date plus 52 weeks, not an announced date |
| 28 Dec 2026 | **The terminal shows everything the S&P 500 files, not only earnings.** Between seasons it stood still: about 15 earnings releases on the 8 working days from 14 to 23 December, against 145 8-Ks and 1,014 insider forms. Announcements get the SEC's own category and their first sentences; insider trades are open-market buys and sells from Form 4, with the ones planned in advance marked. "While you were away" picks at most five things for the watchlist by fixed weights. No model is involved in any of this | `ingest/internal/edgar/excerpt.go`, `ownership.go`; `weight` and `away` in `board/src/releases.js` | The weights are our judgement and untested. The first sentences were readable in 56 of 60 random 8-Ks and left empty in the rest. No accounts: the watchlist stays in the browser |
| 28 Dec 2026 | **A watcher test had been failing unnoticed,** because it skips itself without `DATABASE_URL` and had been run without it. The watcher was right (it retried a filing the test expected it to give up on) | `TestCatchUpStoresEverythingOnce` | Test fixed. `make test-go` sets the variable; a bare `go test` does not |
| 28 Dec 2026 | **Five large Indian companies joined the feed** (INFY, WIT, HDB, IBN, RDY), from their SEC Form 6-K | `eval/universe/india.tickers`, `LetterExcerpt`, `TOPICS` in `board/src/releases.js` | NSE and BSE forbid automated collection, so this is the later US copy: often a day or more behind. Names like "Drug approval or inspection" come from keywords we chose and have not measured. No raised or lowered calls for them |
| 28 Dec 2026 | **Accounts are built and switched off.** Google sign-in only; the database lets a signed-in person read their own watchlist, replace it, or delete the account, and nothing else | `db/accounts.sql`, `tests/test_accounts.py`, `docs/accounts-setup.md` | Attacked on a local imitation of Supabase; the real service is not set up. The tests caught one gap: two tickers could be stored as one entry |
| 28 Dec 2026 | **Security pass.** The local database accepted connections from the whole network with a default password; the grading page would have accepted changes sent by another website | `docker-compose.yml`, `guard` in `ingest/cmd/api/main.go`, `lockdown` in `board/vite.config.js` | Both fixed. Also: ten questions a minute, no internal error text to visitors, fonts served by the site itself, a content policy that blocks foreign code, UTC instead of the laptop's time zone in public files |
| 28 Dec 2026 | **Ask version 2 got 46 of 55 new questions right, version 1 got 41: 0.84 [0.73, 0.93] against 0.75 [0.62, 0.85]. Difference +0.09 [-0.04, +0.22], so not proven better.** Version 2 won 9 questions, version 1 won 4, both missed 5 | `eval/questions/heldout2.jsonl`, `scripts/compare_versions.py score`, `reports/04_graded.csv` | Graded blind by one non-expert. Before the reveal Claude pointed out four likely slips and the grader accepted all four; as first graded it was 45 against 43, with one blank counted wrong. Version 2 answered one of the 10 can't-answer questions (dollars for "how many iPhones") and is slower (median 106 s against 86 s). Faithfulness was not graded. This question set is now used up |

## Open questions

- Which free daily price source has adequate adjustments, delisted coverage and acceptable terms? (Phase 3)
- ~~Which Claude model for generation vs extraction?~~ Phase 2 uses local qwen2.5:7b (no API key). Revisit if extraction accuracy in Phase 3 needs a larger model.
- Are transcripts available from a permitted source? (Deferred; filings first.)
