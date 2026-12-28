package main

import (
	"context"
	"maps"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// labelVersion is the only labeller whose labels the board shows. Must match VERSION in clarity.py: earlier
// versions failed their accuracy test and their labels are still in the table.
const labelVersion = "live-v2"

// release is one row on the board. Label is empty until the release has been read.
type release struct {
	Accession  string    `json:"id"`
	Ticker     *string   `json:"ticker"`
	Company    string    `json:"company"`
	AcceptedAt time.Time `json:"accepted_at"`
	Status     string    `json:"status"`         // queued, failed or done
	SecondsLag *float64  `json:"seconds_to_see"` // only when the watcher was running as it was filed
	URL        *string   `json:"url"`
	Label      *string   `json:"label"`
	Quote      *string   `json:"quote"`
	Check      *string   `json:"check"` // why a label is what it is: exact, unclear_wording or model_disagrees
	CIK        string    `json:"-"`
}

// event is an announcement (its 8-K item numbers) or an insider's open-market trade.
type event struct {
	ID         string    `json:"id"`
	Ticker     *string   `json:"ticker"`
	Company    string    `json:"company"`
	AcceptedAt time.Time `json:"accepted_at"`
	SecondsLag *float64  `json:"seconds_to_see,omitempty"`
	URL        string    `json:"url"`
	Items      *string   `json:"items,omitempty"`
	Action     *string   `json:"action,omitempty"`
	Who        *string   `json:"who,omitempty"`
	Role       *string   `json:"role,omitempty"`
	Shares     *float64  `json:"shares,omitempty"`
	Value      *float64  `json:"value,omitempty"`
	Planned    *bool     `json:"planned,omitempty"`
	Excerpt    *string   `json:"excerpt,omitempty"` // of an announcement
	CIK        string    `json:"-"`
}

// recentEvents returns the newest events of the watched companies. The public site keeps as many days: tape.py.
func (s *server) recentEvents(ctx context.Context, limit int) ([]event, error) {
	names, err := s.watchedNames()
	if err != nil {
		return nil, err
	}
	rows, err := s.db.Query(ctx, `SELECT e.id, c.ticker, coalesce(c.name, ''), e.accepted_at, e.seconds_to_see, e.url,
		e.items, e.action, e.who, e.role, e.shares, e.value, e.planned, e.excerpt, e.cik
		FROM events e LEFT JOIN companies c USING (cik)
		WHERE e.cik = ANY($1) AND e.accepted_at > now() - interval '90 days' ORDER BY e.accepted_at DESC, e.id LIMIT $2`,
		slices.Collect(maps.Keys(names)), limit)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[event])
	for i, e := range out {
		if name := names[e.CIK]; name != "" {
			out[i].Company = name
		}
	}
	return out, err
}

const joinLabel = ` LEFT JOIN signals s ON s.document_id = d.id AND s.kind = 'guidance_direction'
	AND s.extractor LIKE '` + labelVersion + `/%'`

const stored = `SELECT d.accession_no, c.ticker, c.name, d.published_at, 'done', NULL::float8, d.source_url,
	s.value, s.quote, s.quote_check, c.cik
	FROM documents d JOIN companies c ON c.id = d.company_id` + joinLabel + `
	WHERE d.form = '8-K' AND d.doc_kind = 'ex99_1' `

// shortcut: the newest 200 live filings, page through older ones when a season has filled the list.
const live = `SELECT f.accession_no, c.ticker, coalesce(c.name, f.company), f.accepted_at, f.status,
	CASE WHEN f.live THEN extract(epoch FROM f.first_seen_at - f.accepted_at)::float8 END, d.source_url,
	s.value, s.quote, s.quote_check, f.cik
	FROM filings f LEFT JOIN companies c ON c.cik = f.cik
	LEFT JOIN documents d ON d.accession_no = f.accession_no AND d.doc_kind = 'ex99_1'` + joinLabel + `
	WHERE f.status <> 'ignored' AND f.items LIKE '%2.02%' ORDER BY f.accepted_at DESC, f.accession_no LIMIT 200`

func (s *server) releases(ctx context.Context, sql string, args ...any) ([]release, error) {
	rows, err := s.db.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[release])
	if out == nil {
		out = []release{}
	}
	names, _ := s.watchedNames() // without the list, the SEC's own spelling stays: "CINTAS CORP"
	for i, x := range out {
		out[i].AcceptedAt = x.AcceptedAt.UTC() // not this computer's own time zone: the replay day is published
		if name := names[x.CIK]; name != "" {
			out[i].Company = name
		}
	}
	return out, err
}

// board returns the live filings, or with ?day=YYYY-MM-DD every release of that US day, newest first.
func (s *server) board(w http.ResponseWriter, r *http.Request) {
	if s.db == nil {
		writeJSON(w, 503, map[string]string{"error": "no database: set DATABASE_URL"})
		return
	}
	out := map[string]any{}
	var list []release
	var err error
	if q := r.URL.Query().Get("day"); q != "" {
		day, perr := time.Parse("2006-01-02", q)
		if perr != nil {
			writeJSON(w, 400, map[string]string{"error": "day must be YYYY-MM-DD"})
			return
		}
		list, err = s.releases(r.Context(), stored+`AND d.published_at >= $1::date::timestamp AT TIME ZONE 'America/New_York'
			AND d.published_at < ($1::date + 1)::timestamp AT TIME ZONE 'America/New_York'
			ORDER BY d.published_at DESC, d.accession_no`, day)
	} else {
		var ago *float64
		err = s.db.QueryRow(r.Context(),
			`SELECT (SELECT extract(epoch FROM now() - at)::float8 FROM watch_state WHERE name = 'poll')`).Scan(&ago)
		out["seconds_since_check"] = ago
		if err == nil {
			list, err = s.releases(r.Context(), live)
		}
		if err == nil {
			out["events"], err = s.recentEvents(r.Context(), 100)
		}
	}
	if err != nil {
		serverError(w, err)
		return
	}
	out["releases"] = list
	writeJSON(w, 200, out)
}

// tapeSince is where the terminal's history starts: every S&P 500 company has about four reports since then.
const tapeSince = "2026-01-01"

// tape returns the recent events and every labelled release since tapeSince from the companies the watcher follows, newest first.
// The public site reads the same thing from a file: src/signaldesk/tape.py.
func (s *server) tape(w http.ResponseWriter, r *http.Request) {
	if s.db == nil {
		writeJSON(w, 503, map[string]string{"error": "no database: set DATABASE_URL"})
		return
	}
	names, err := s.watchedNames()
	if err != nil {
		serverError(w, err)
		return
	}
	ciks := slices.Collect(maps.Keys(names))
	list, err := s.releases(r.Context(), stored+`AND s.value IS NOT NULL AND d.published_at >= $1 AND c.cik = ANY($2)
		ORDER BY d.published_at DESC, d.accession_no`, tapeSince, ciks)
	if err != nil {
		serverError(w, err)
		return
	}
	events, err := s.recentEvents(r.Context(), 1e6)
	if err != nil {
		serverError(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"releases": list, "events": events})
}

// watchedNames reads the lists the watcher follows, "AAPL 0000320193  # Apple Inc.", as CIK -> name.
func (s *server) watchedNames() (map[string]string, error) {
	text := ""
	for _, path := range strings.Split(s.watched, ",") {
		file, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		text += string(file) + "\n"
	}
	names := map[string]string{}
	for _, line := range strings.Split(text, "\n") {
		entry, name, _ := strings.Cut(line, "#")
		if f := strings.Fields(entry); len(f) >= 2 && names[f[1]] == "" {
			names[f[1]] = strings.TrimSpace(name)
		}
	}
	return names, nil
}
