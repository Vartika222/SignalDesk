-- The tape: what the terminal shows, for the Go server (board.go) and the public site's file (tape.py) alike.
-- Its four rules live here only: what is an earnings release, whose labels count, and how far back each list goes.

-- Every S&P 500 company has about four reports since then.
CREATE FUNCTION releases_since() RETURNS timestamptz LANGUAGE sql IMMUTABLE AS
$$ SELECT '2026-01-01 00:00+00'::timestamptz $$;

CREATE FUNCTION events_since() RETURNS timestamptz LANGUAGE sql STABLE AS
$$ SELECT now() - interval '90 days' $$;

-- About 1% of releases have no exhibit: then the 8-K itself is stored as 'primary', which happens for earnings 8-Ks
-- only (ingestFiling). The label is NULL until live-v2 has read the release: earlier versions failed their accuracy
-- test. It is VERSION in clarity.py; a new version needs a new migration.
DROP VIEW IF EXISTS earnings_releases;
CREATE VIEW earnings_releases AS
SELECT d.id, d.accession_no, d.published_at, d.source_url, d.raw_path, c.cik, c.ticker, c.name AS company,
       s.value AS label, s.quote, s.quote_check
FROM documents d
JOIN companies c ON c.id = d.company_id
LEFT JOIN signals s ON s.document_id = d.id AND s.kind = 'guidance_direction' AND s.extractor LIKE 'live-v2/%'
WHERE d.form = '8-K' AND d.doc_kind IN ('ex99_1', 'primary');
