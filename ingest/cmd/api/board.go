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

// recentEvents returns the newest events of the watched companies.
func (s *server) recentEvents(ctx context.Context, limit int) ([]event, error) {
	names, err := s.watchedNames()
	if err != nil {
		return nil, err
	}
	rows, err := s.db.Query(ctx, `SELECT e.id, c.ticker, coalesce(c.name, ''), e.accepted_at, e.seconds_to_see, e.url,
		e.items, e.action, e.who, e.role, e.shares, e.value, e.planned, e.excerpt, e.cik
		FROM events e LEFT JOIN companies c USING (cik)
		WHERE e.cik = ANY($1) AND e.accepted_at > events_since() ORDER BY e.accepted_at DESC, e.id LIMIT $2`,
		slices.Collect(maps.Keys(names)), limit)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[event])
	for i, e := range out {
		if c := names[e.CIK]; c.name != "" { // a company's first event can come before its row in companies
			out[i].Ticker, out[i].Company = &c.ticker, c.name
		}
	}
	return out, err
}

const stored = `SELECT accession_no, ticker, company, published_at, 'done', NULL::float8, source_url,
	label, quote, quote_check, cik
	FROM earnings_releases WHERE `

// shortcut: the newest 200 live filings, page through older ones when a season has filled the list.
const live = `SELECT f.accession_no, c.ticker, coalesce(c.name, f.company), f.accepted_at, f.status,
	CASE WHEN f.live THEN extract(epoch FROM f.first_seen_at - f.accepted_at)::float8 END, d.source_url,
	d.label, d.quote, d.quote_check, f.cik
	FROM filings f LEFT JOIN companies c ON c.cik = f.cik
	LEFT JOIN earnings_releases d ON d.accession_no = f.accession_no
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
		if c := names[x.CIK]; c.name != "" {
			out[i].Ticker, out[i].Company = &c.ticker, c.name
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
		list, err = s.releases(r.Context(), stored+`published_at >= $1::date::timestamp AT TIME ZONE 'America/New_York'
			AND published_at < ($1::date + 1)::timestamp AT TIME ZONE 'America/New_York'
			ORDER BY published_at DESC, accession_no`, day)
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

// tape returns the recent events and every labelled release from the companies the watcher follows, newest first.
// The public site reads the same thing from a file, tape.py. What belongs on it: db/migrations/012_tape.sql.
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
	list, err := s.releases(r.Context(), stored+`label IS NOT NULL AND published_at >= releases_since() AND cik = ANY($1)
		ORDER BY published_at DESC, accession_no`, ciks)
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

type watchedCompany struct{ ticker, name string }

// watchedNames reads the lists the watcher follows, "AAPL 0000320193  # Apple Inc.", by CIK.
func (s *server) watchedNames() (map[string]watchedCompany, error) {
	text := ""
	for _, path := range strings.Split(s.watched, ",") {
		file, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		text += string(file) + "\n"
	}
	names := map[string]watchedCompany{}
	for _, line := range strings.Split(text, "\n") {
		entry, name, _ := strings.Cut(line, "#")
		if f := strings.Fields(entry); len(f) >= 2 && names[f[1]].name == "" {
			names[f[1]] = watchedCompany{f[0], strings.TrimSpace(name)}
		}
	}
	return names, nil
}
