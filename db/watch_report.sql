-- Delays count only filings accepted while the watcher was polling, so catch-up after downtime is left out.
SELECT 'seconds until seen, every 8-K' AS measure, count(*) AS n,
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_seen_at - accepted_at))::numeric, 1) AS median,
       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM first_seen_at - accepted_at))::numeric, 1) AS p95,
       round(max(extract(epoch FROM first_seen_at - accepted_at))::numeric, 1) AS worst
FROM filings WHERE live AND seen_by = 'feed' AND form <> '4'
UNION ALL
SELECT 'seconds until stored, followed earnings', count(*),
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM stored_at - accepted_at))::numeric, 1),
       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM stored_at - accepted_at))::numeric, 1),
       round(max(extract(epoch FROM stored_at - accepted_at))::numeric, 1)
FROM filings WHERE live AND status = 'done' AND items LIKE '%2.02%'
UNION ALL
SELECT 'seconds until labelled, followed earnings', count(*),
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM s.created_at - f.accepted_at))::numeric, 1),
       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM s.created_at - f.accepted_at))::numeric, 1),
       round(max(extract(epoch FROM s.created_at - f.accepted_at))::numeric, 1)
FROM filings f JOIN documents d USING (accession_no)
JOIN (SELECT document_id, min(created_at) AS created_at FROM signals WHERE extractor LIKE 'live-%'
      GROUP BY document_id) s ON s.document_id = d.id  -- the first label: a new version labels old filings again
WHERE f.live
UNION ALL
SELECT form || ' filings ' || status || ', found by ' || seen_by, count(*), NULL, NULL, NULL
FROM filings GROUP BY form, status, seen_by;
