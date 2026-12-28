package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// Seen is a filing the watcher has noticed. Wanted ones are queued; the rest are only logged.
type Seen struct {
	AccessionNo, CIK, Company, Items string
	FiledDate, AcceptedAt            time.Time
	Live, Wanted                     bool
}

// SaveSeen records filings in one transaction and returns how many were newly queued. Seeing a filing
// again changes nothing, with two exceptions: it was logged under a co-registrant we do not follow, or
// a sweep finds one that had failed. Both are queued.
func (s *Store) SaveSeen(ctx context.Context, by string, rows []Seen) (int, error) {
	queued := 0
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		for _, r := range rows {
			status := "ignored"
			if r.Wanted {
				status = "queued"
			}
			tag, err := tx.Exec(ctx, `
				INSERT INTO filings (accession_no, cik, company, items, filed_date, accepted_at, seen_by, live, status)
				VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
				ON CONFLICT (accession_no) DO UPDATE
				SET cik = EXCLUDED.cik, company = EXCLUDED.company, status = 'queued', attempts = 0, next_attempt_at = now()
				WHERE EXCLUDED.status = 'queued'
				  AND (filings.status = 'ignored' OR (filings.status = 'failed' AND EXCLUDED.seen_by = 'sweep'))`,
				r.AccessionNo, r.CIK, r.Company, r.Items, r.FiledDate, r.AcceptedAt, by, r.Live, status)
			if err != nil {
				return err
			}
			if r.Wanted {
				queued += int(tag.RowsAffected())
			}
		}
		return nil
	})
	return queued, err
}

// Job is a claimed filing.
type Job struct {
	AccessionNo, CIK, Company, Items string
	FiledDate                        time.Time
	Attempts                         int
}

// Claim takes the next due filing for the length of the lease, or returns nil. A claim that is neither
// finished nor failed (the process died) comes due again when its lease runs out.
func (s *Store) Claim(ctx context.Context, lease time.Duration) (*Job, error) {
	var j Job
	err := s.pool.QueryRow(ctx, `
		UPDATE filings SET attempts = attempts + 1, next_attempt_at = now() + $1::interval
		WHERE accession_no = (SELECT accession_no FROM filings
			WHERE status = 'queued' AND next_attempt_at <= now()
			ORDER BY accepted_at DESC LIMIT 1 FOR UPDATE SKIP LOCKED)
		RETURNING accession_no, cik, company, items, filed_date, attempts`, lease).
		Scan(&j.AccessionNo, &j.CIK, &j.Company, &j.Items, &j.FiledDate, &j.Attempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &j, err
}

func (s *Store) Finish(ctx context.Context, accession string) error {
	_, err := s.pool.Exec(ctx, `UPDATE filings SET status = 'done', stored_at = now(), last_error = NULL
		WHERE accession_no = $1 AND status <> 'done'`, accession)
	return err
}

// Unfinished counts filings still waiting to be stored, or given up on.
func (s *Store) Unfinished(ctx context.Context) (n int, err error) {
	err = s.pool.QueryRow(ctx, `SELECT count(*) FROM filings WHERE status IN ('queued', 'failed')`).Scan(&n)
	return n, err
}

// Retry records an error and tries again after wait, or gives up when final is set.
func (s *Store) Retry(ctx context.Context, accession string, cause error, wait time.Duration, final bool) error {
	_, err := s.pool.Exec(ctx, `UPDATE filings SET last_error = $2, next_attempt_at = now() + $3::interval,
		status = CASE WHEN $4 THEN 'failed' ELSE status END
		WHERE accession_no = $1 AND status = 'queued'`, accession, cause.Error(), wait, final)
	return err
}

// State returns when the named watcher task last got to; the zero time if it never ran.
func (s *Store) State(ctx context.Context, name string) (time.Time, error) {
	var at time.Time
	err := s.pool.QueryRow(ctx, `SELECT at FROM watch_state WHERE name = $1`, name).Scan(&at)
	if errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, nil
	}
	return at, err
}

func (s *Store) SetState(ctx context.Context, name string, at time.Time) error {
	_, err := s.pool.Exec(ctx, `INSERT INTO watch_state (name, at) VALUES ($1, $2)
		ON CONFLICT (name) DO UPDATE SET at = EXCLUDED.at`, name, at)
	return err
}
