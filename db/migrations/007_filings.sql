-- Live watcher. One row per 8-K the SEC feed has shown us: the work queue and the delay log in one.
CREATE TABLE filings (
    accession_no    TEXT PRIMARY KEY,
    cik             TEXT NOT NULL,
    company         TEXT NOT NULL,
    items           TEXT NOT NULL,             -- e.g. "2.02,9.01"
    filed_date      DATE NOT NULL,
    accepted_at     TIMESTAMPTZ NOT NULL,
    first_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    seen_by         TEXT NOT NULL CHECK (seen_by IN ('feed', 'sweep')),
    live            BOOLEAN NOT NULL,          -- accepted while we were polling, so its delay is a fair measure
    status          TEXT NOT NULL CHECK (status IN ('queued', 'done', 'failed', 'ignored')),
    attempts        INT NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),  -- a claim pushes this forward: it is the lease
    last_error      TEXT,
    stored_at       TIMESTAMPTZ                -- when its press release was safely in documents
);
CREATE INDEX filings_queued ON filings (next_attempt_at) WHERE status = 'queued';

-- How far each watcher task has got. Moved forward only after the work it covers is saved.
CREATE TABLE watch_state (
    name TEXT PRIMARY KEY,
    at   TIMESTAMPTZ NOT NULL
);
