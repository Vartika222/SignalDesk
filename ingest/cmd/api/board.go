package main

import (
	"context"
	"net/http"
	"os"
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
}

const joinLabel = ` LEFT JOIN signals s ON s.document_id = d.id AND s.kind = 'guidance_direction'
	AND s.extractor LIKE '` + labelVersion + `/%'`

const stored = `SELECT d.accession_no, c.ticker, c.name, d.published_at, 'done', NULL::float8, d.source_url,
	s.value, s.quote, s.quote_check
	FROM documents d JOIN companies c ON c.id = d.company_id` + joinLabel + `
	WHERE d.form = '8-K' AND d.doc_kind = 'ex99_1' `

// shortcut: the newest 200 live filings, page through older ones when a season has filled the list.
const live = `SELECT f.accession_no, c.ticker, coalesce(c.name, f.company), f.accepted_at, f.status,
	CASE WHEN f.live THEN extract(epoch FROM f.first_seen_at - f.accepted_at)::float8 END, d.source_url,
	s.value, s.quote, s.quote_check
	FROM filings f LEFT JOIN companies c ON c.cik = f.cik
	LEFT JOIN documents d ON d.accession_no = f.accession_no AND d.doc_kind = 'ex99_1'` + joinLabel + `
	WHERE f.status <> 'ignored' ORDER BY f.accepted_at DESC, f.accession_no LIMIT 200`

func (s *server) releases(ctx context.Context, sql string, args ...any) ([]release, error) {
	rows, err := s.db.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[release])
	if out == nil {
		out = []release{}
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
	}
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	out["releases"] = list
	writeJSON(w, 200, out)
}

// followable lists the companies the watcher watches, from the same file it reads: following any other
// company would silently never alert.
func (s *server) followable(w http.ResponseWriter, r *http.Request) {
	type company struct {
		Ticker string `json:"ticker"`
		Name   string `json:"name"`
	}
	if s.db == nil {
		writeJSON(w, 503, map[string]string{"error": "no database: set DATABASE_URL"})
		return
	}
	file, err := os.ReadFile(s.watched)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	tickers := map[string]string{} // CIK -> the ticker the board shows, which wins over the file's
	rows, err := s.db.Query(r.Context(), `SELECT cik, ticker FROM companies WHERE ticker IS NOT NULL`)
	if err == nil {
		var cik, ticker string
		_, err = pgx.ForEachRow(rows, []any{&cik, &ticker}, func() error { tickers[cik] = ticker; return nil })
	}
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	list, listed := []company{}, map[string]bool{}
	for _, line := range strings.Split(string(file), "\n") { // "AAPL 0000320193  # Apple Inc."
		entry, name, _ := strings.Cut(line, "#")
		f := strings.Fields(entry)
		if len(f) < 2 || listed[f[1]] { // two share classes are one company
			continue
		}
		listed[f[1]] = true
		if t, ok := tickers[f[1]]; ok {
			f[0] = t
		}
		list = append(list, company{f[0], strings.TrimSpace(name)})
	}
	writeJSON(w, 200, map[string]any{"companies": list})
}

// company returns a company's name and its last 8 releases (as many as `signaldesk board-label` labels).
func (s *server) company(w http.ResponseWriter, r *http.Request) {
	if s.db == nil {
		writeJSON(w, 503, map[string]string{"error": "no database: set DATABASE_URL"})
		return
	}
	list, err := s.releases(r.Context(), stored+`AND c.ticker = $1 ORDER BY d.published_at DESC LIMIT 8`,
		r.PathValue("ticker"))
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	if len(list) == 0 {
		writeJSON(w, 404, map[string]string{"error": "no releases stored for this company"})
		return
	}
	writeJSON(w, 200, map[string]any{"releases": list})
}
