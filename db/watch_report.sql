-- Delays count only filings accepted while the watcher was polling, so catch-up after downtime is left out.
SELECT 'seconds until seen, every 8-K' AS measure, count(*) AS n,
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_seen_at - accepted_at))::numeric, 1) AS median,
       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM first_seen_at - accepted_at))::numeric, 1) AS p95,
       round(max(extract(epoch FROM first_seen_at - accepted_at))::numeric, 1) AS worst
FROM filings WHERE live AND seen_by = 'feed'
UNION ALL
SELECT 'seconds until stored, followed earnings', count(*),
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM stored_at - accepted_at))::numeric, 1),
       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM stored_at - accepted_at))::numeric, 1),
       round(max(extract(epoch FROM stored_at - accepted_at))::numeric, 1)
FROM filings WHERE live AND status = 'done'
UNION ALL
SELECT 'filings ' || status || ', found by ' || seen_by, count(*), NULL, NULL, NULL
FROM filings GROUP BY status, seen_by;
