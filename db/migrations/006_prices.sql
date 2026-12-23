-- Phase 3 price cache. series is a company's CIK, or a market symbol such as SPY. Prices are kept as
-- the source gives them, plus its split/dividend-adjusted open and close for returns.
CREATE TABLE prices (
    series     TEXT NOT NULL,
    day        DATE NOT NULL,
    open       DOUBLE PRECISION,
    high       DOUBLE PRECISION,
    low        DOUBLE PRECISION,
    close      DOUBLE PRECISION,
    volume     BIGINT,
    adj_open   DOUBLE PRECISION,
    adj_close  DOUBLE PRECISION,
    source     TEXT NOT NULL,                  -- tiingo
    PRIMARY KEY (series, day, source)
);

-- One row per API request, so the monthly unique-symbol cap of a free tier is counted locally and a
-- stopped run resumes without re-fetching.
CREATE TABLE price_fetches (
    id          BIGSERIAL PRIMARY KEY,
    source      TEXT NOT NULL,
    symbol      TEXT NOT NULL,                 -- as sent to the source, e.g. BRK-B
    series      TEXT NOT NULL,
    start_day   DATE NOT NULL,
    end_day     DATE NOT NULL,
    status      TEXT NOT NULL,                 -- ok | not_found | error
    rows        INT NOT NULL DEFAULT 0,
    detail      TEXT,
    fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX price_fetches_month ON price_fetches (source, fetched_at);
