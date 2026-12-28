SHELL := /bin/bash
-include .env
export

.PHONY: up down migrate ingest-dev ingest-dry index watch watch-labels watch-report board board-label season-label demo-data demo test test-fast test-go test-board lint notebooks worker api grades

up:              ## start Postgres + pgvector and apply migrations
	docker compose up -d --wait
	uv run signaldesk db migrate

down:
	docker compose down

migrate:
	uv run signaldesk db migrate

bin/ingest: ingest/go.mod $(wildcard ingest/cmd/ingest/*.go) ingest/internal/edgar/*.go ingest/internal/store/*.go
	cd ingest && go build -o ../bin/ingest ./cmd/ingest

ingest-dry: bin/ingest   ## list what the dev slice would fetch (needs SEC_USER_AGENT)
	./bin/ingest -tickers-file eval/dev_slice_tickers.txt -forms 10-K:1,10-Q:2,8-K:2 -dry-run

ingest-dev: bin/ingest   ## fetch the ~50-document dev slice
	./bin/ingest -tickers-file eval/dev_slice_tickers.txt -forms 10-K:1,10-Q:2,8-K:2

universe:        ## S&P 500 members 2019-2025 (leavers included) with CIKs -> eval/universe/
	uv run signaldesk universe

# Every earnings release (8-K Item 2.02 + EX-99.1) since 2019. TICKERS=eval/universe/pilot.tickers for the pilot.
TICKERS ?= eval/universe/sp500_2019_2025.tickers
ingest-universe: bin/ingest
	./bin/ingest -tickers-file $(TICKERS) -forms 8-K:0 -since 2019-01-01 -max-older-pages 40 $(ARGS)

prices:          ## daily prices from Tiingo's free tier: ~10 h, 500 companies a month; run again next month
	uv run signaldesk prices

# ARGS="-since 2026-10-01" first fills in everything filed since that day.
watch: bin/ingest ## store S&P 500 earnings releases, announcements and insider trades, and five Indian companies' announcements, as they are filed (Ctrl-C to stop; safe to kill)
	./bin/ingest -watch -tickers-file eval/universe/sp500_current.tickers -foreign-file eval/universe/india.tickers $(ARGS)

watch-labels:    ## label what `make watch` stores: raised, lowered or not sure (needs Ollama; run beside it)
	uv run signaldesk watch-labels

watch-report:    ## how far behind the SEC the feed runs, and what the queue holds
	docker compose exec -T db psql -U signaldesk -c "$$(cat db/watch_report.sql)"

BOARD := ingest/cmd/api/web/board/index.html
board: $(BOARD)  ## build the landing page and terminal (React, needs Node); the Go server embeds it
board/node_modules: board/package-lock.json
	cd board && npm ci && touch node_modules
$(BOARD): board/node_modules board/index.html board/vite.config.js $(wildcard board/src/*) ingest/cmd/api/web/style.css
	cd board && npm run build

board-label:     ## label the replay day and the releases company pages show (needs Ollama; safe to stop)
	uv run signaldesk board-label

season-label:    ## label every S&P 500 release since January 2026 for the terminal (hours; safe to stop)
	uv run signaldesk season-label

demo-data:       ## save the tape, the busiest day and the graded answers for the public site (needs `make api` running)
	cd board && node save-demo.js
	uv run signaldesk tape
	uv run signaldesk demo-answers

demo: board/node_modules ## build the public site into board/dist: plain files, no server or database
	cd board && npm run build:demo

bin/api: ingest/go.mod $(BOARD) $(wildcard ingest/cmd/api/*.go ingest/cmd/api/web/*)
	cd ingest && go build -o ../bin/api ./cmd/api

worker:          ## answer worker (search models + local LLM), localhost:8001
	uv run signaldesk worker

api: bin/api     ## http://127.0.0.1:8080 is the site; http://127.0.0.1:8079 is your private /grade and /label (run `make worker` too)
	./bin/api

grades:          ## faithfulness / correctness from the grading sheet, with 95% CIs
	uv run signaldesk grades

index:           ## parse -> chunk (3 configs) -> embed (2 models)
	uv run signaldesk index

test: test-go test-board ## all tests
	uv run pytest -q

test-fast:       ## unit tests without model downloads
	uv run pytest -q -m "not models"

test-go:
	cd ingest && go vet ./... && go test ./...

test-board: board/node_modules
	cd board && npm test

lint:
	uv run ruff check src tests notebooks

notebooks:       ## execute notebooks; executed copies land in reports/
	uv run python scripts/run_notebooks.py
