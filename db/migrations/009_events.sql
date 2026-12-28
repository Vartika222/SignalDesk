-- The terminal shows every announcement and insider trade of the watched companies, not only earnings.
ALTER TABLE filings ADD COLUMN form TEXT NOT NULL DEFAULT '8-K';

-- Open-market buys and sells from Form 4. Grants, gifts and option exercises say little, so they are left out.
CREATE TABLE insider_trades (
    accession_no TEXT NOT NULL REFERENCES filings,
    action       TEXT NOT NULL CHECK (action IN ('buy', 'sell')),
    cik          TEXT NOT NULL,             -- the company traded; the filing may be listed under the trader
    who          TEXT NOT NULL,
    role         TEXT NOT NULL,
    shares       FLOAT8 NOT NULL,
    value        FLOAT8 NOT NULL,           -- US dollars
    planned      BOOLEAN NOT NULL,          -- under a trading plan set up earlier (Rule 10b5-1)
    PRIMARY KEY (accession_no, action)
);

-- One row per thing to show. Read by the API (board.go) and the public site's file (tape.py).
CREATE VIEW events AS
SELECT f.accession_no || coalesce('-' || t.action, '') AS id, coalesce(t.cik, f.cik) AS cik, f.accepted_at,
       CASE WHEN f.live THEN extract(epoch FROM f.first_seen_at - f.accepted_at)::float8 END AS seconds_to_see,
       'https://www.sec.gov/Archives/edgar/data/' || f.cik::bigint || '/' || replace(f.accession_no, '-', '')
           || '/' || f.accession_no || '-index.htm' AS url,
       nullif(f.items, '') AS items, t.action, t.who, t.role, t.shares, t.value, t.planned
FROM filings f LEFT JOIN insider_trades t USING (accession_no)
-- 2.02 (earnings) has its own labelled row and 9.01 only says there are attachments
WHERE f.cik <> '' AND (t.action IS NOT NULL OR (f.form = '8-K' AND f.items !~ '^(2\.02|9\.01|,)*$'));
