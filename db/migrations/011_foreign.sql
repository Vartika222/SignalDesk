-- Foreign companies announce on Form 6-K, which has no item numbers: "6-K" stands in for them.
CREATE OR REPLACE VIEW events AS
SELECT f.accession_no || coalesce('-' || t.action, '') AS id, coalesce(t.cik, f.cik) AS cik, f.accepted_at,
       CASE WHEN f.live THEN extract(epoch FROM f.first_seen_at - f.accepted_at)::float8 END AS seconds_to_see,
       'https://www.sec.gov/Archives/edgar/data/' || f.cik::bigint || '/' || replace(f.accession_no, '-', '')
           || '/' || f.accession_no || '-index.htm' AS url,
       CASE WHEN f.form = '6-K' THEN '6-K' ELSE nullif(f.items, '') END AS items,
       t.action, t.who, t.role, t.shares, t.value, t.planned,
       nullif(f.excerpt, '') AS excerpt
FROM filings f LEFT JOIN insider_trades t USING (accession_no)
WHERE f.cik <> '' AND (t.action IS NOT NULL OR f.form = '6-K' OR (f.form = '8-K' AND f.items !~ '^(2\.02|9\.01|,)*$'));
