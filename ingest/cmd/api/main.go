// Command api serves the public site (landing, terminal, ask) and forwards questions to the
// Python answer worker (`uv run signaldesk worker`), which holds the search models and the LLM.
// The owner's grading and labelling pages write files, so they get their own address on this machine only.
package main

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed web
var webFS embed.FS

var tickerRe = regexp.MustCompile(`^[A-Z][A-Z.\-]{0,9}$`)

type askRequest struct {
	Question string   `json:"question"`
	Tickers  []string `json:"tickers"`
	AsOf     string   `json:"as_of"` // YYYY-MM-DD: filings published on or before that day (UTC)
}

// validate checks input at the trust boundary and returns the body sent to the worker.
func (r askRequest) validate() (map[string]any, error) {
	q := strings.TrimSpace(r.Question)
	if q == "" || utf8.RuneCountInString(q) > 500 {
		return nil, errors.New("question must be 1-500 characters")
	}
	if len(r.Tickers) > 10 {
		return nil, errors.New("at most 10 tickers")
	}
	for _, t := range r.Tickers {
		if !tickerRe.MatchString(t) {
			return nil, errors.New("tickers look like AAPL or BRK.B")
		}
	}
	out := map[string]any{"question": q, "tickers": r.Tickers}
	if r.AsOf != "" {
		d, err := time.Parse("2006-01-02", r.AsOf)
		if err != nil {
			return nil, errors.New("as_of must be YYYY-MM-DD")
		}
		out["as_of"] = d.Add(24*time.Hour - time.Second).Format(time.RFC3339)
	}
	return out, nil
}

type server struct {
	worker  string
	client  *http.Client
	db      *pgxpool.Pool // nil when DATABASE_URL is unset; the ticker list is then empty
	grading *gradingSheet
	labels  *labelSheet
	asks    *allowance // each question keeps the model busy for a minute or two
	watched string     // the tickers files `make watch` follows, with commas between
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func (s *server) ask(w http.ResponseWriter, r *http.Request) {
	var req askRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		writeJSON(w, 400, map[string]string{"error": "bad JSON"})
		return
	}
	body, err := req.validate()
	if err != nil {
		writeJSON(w, 400, map[string]string{"error": err.Error()})
		return
	}
	if !s.asks.take(time.Now()) {
		w.Header().Set("Retry-After", "60")
		writeJSON(w, 429, map[string]string{"error": "too many questions at once: try again in a minute"})
		return
	}
	buf, _ := json.Marshal(body)
	wreq, _ := http.NewRequestWithContext(r.Context(), "POST", s.worker+"/ask", bytes.NewReader(buf))
	wreq.Header.Set("Content-Type", "application/json")
	resp, err := s.client.Do(wreq)
	if err != nil {
		writeJSON(w, 502, map[string]string{"error": "answer worker not reachable: start it with `make worker`"})
		return
	}
	defer resp.Body.Close()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(resp.StatusCode)
	io.Copy(w, resp.Body)
}

// companies lists only tickers with searchable passages: the study universe has hundreds more whose
// releases are downloaded but not indexed, and asking about those finds nothing.
func (s *server) companies(w http.ResponseWriter, r *http.Request) {
	tickers := []string{}
	if s.db != nil {
		rows, err := s.db.Query(r.Context(), `SELECT ticker FROM companies co
			WHERE EXISTS (SELECT 1 FROM chunks c WHERE c.company_id = co.id) ORDER BY ticker`)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var t string
				if rows.Scan(&t) == nil {
					tickers = append(tickers, t)
				}
			}
		}
	}
	writeJSON(w, 200, tickers)
}

func (s *server) gradingRows(w http.ResponseWriter, r *http.Request) {
	rows, err := s.grading.Rows()
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, 200, rows)
}

func (s *server) grade(w http.ResponseWriter, r *http.Request) {
	var cells map[string]string
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&cells); err != nil {
		writeJSON(w, 400, map[string]string{"error": "bad JSON"})
		return
	}
	if err := s.grading.Grade(r.PathValue("id"), cells); err != nil {
		writeJSON(w, 400, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (s *server) labelRows(w http.ResponseWriter, r *http.Request) {
	rows, err := s.labels.Rows()
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, 200, rows)
}

func (s *server) setLabel(w http.ResponseWriter, r *http.Request) {
	var cells map[string]string
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&cells); err != nil {
		writeJSON(w, 400, map[string]string{"error": "bad JSON"})
		return
	}
	if err := s.labels.Set(r.PathValue("id"), cells); err != nil {
		writeJSON(w, 400, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// labelDoc serves the stored press release. It is untrusted filing HTML: the CSP blocks scripts and
// every request (images, fonts, links out), and the label page frames it with sandbox (no scripts).
func (s *server) labelDoc(w http.ResponseWriter, r *http.Request) {
	path, err := s.labels.DocPath(r.PathValue("id"))
	if err != nil {
		http.Error(w, err.Error(), 404)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
	http.ServeFile(w, r, path)
}

// serverError logs what went wrong and tells the visitor only that something did: database errors name tables and hosts.
func serverError(w http.ResponseWriter, err error) {
	log.Printf("error: %v", err)
	writeJSON(w, 500, map[string]string{"error": "something went wrong on our side"})
}

// guard refuses what other websites could do through the owner's own browser (post to this server, or reach it under
// a name of theirs), and tells browsers to load and send nothing we did not ask for.
func guard(next http.Handler) http.Handler {
	next = http.NewCrossOriginProtection().Handler(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, _, err := net.SplitHostPort(r.Host)
		if err != nil {
			host = r.Host
		}
		if ip := net.ParseIP(host); host != "localhost" && (ip == nil || !ip.IsLoopback()) {
			http.Error(w, "this server answers on this computer only", http.StatusMisdirectedRequest)
			return
		}
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "SAMEORIGIN")
		h.Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

// allowance lets n calls through per window.
// shortcut: one allowance for everybody, count per visitor when strangers can reach this server.
type allowance struct {
	mu     sync.Mutex
	n      int
	window time.Duration
	used   []time.Time
}

func (a *allowance) take(now time.Time) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	for len(a.used) > 0 && now.Sub(a.used[0]) >= a.window {
		a.used = a.used[1:]
	}
	if len(a.used) >= a.n {
		return false
	}
	a.used = append(a.used, now)
	return true
}

func page(name string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { http.ServeFileFS(w, r, webFS, "web/"+name) }
}

// routes is the public site.
func (s *server) routes() http.Handler {
	web, _ := fs.Sub(webFS, "web")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /ask", page("ask.html"))
	mux.HandleFunc("GET /style.css", page("style.css"))
	for _, path := range []string{"GET /{$}", "GET /terminal", "GET /account", "GET /company/{ticker}"} {
		mux.HandleFunc(path, page("board/index.html")) // the React app, built from board/ by `make api`
	}
	for _, old := range []string{"/dashboard", "/live", "/alerts"} {
		mux.Handle("GET "+old, http.RedirectHandler("/terminal", http.StatusMovedPermanently))
	}
	mux.Handle("GET /replay", http.RedirectHandler("/#day", http.StatusMovedPermanently))
	mux.Handle("GET /board/assets/", http.FileServerFS(web))
	mux.HandleFunc("GET /api/board", s.board)
	mux.HandleFunc("GET /api/tape", s.tape)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]bool{"ok": true}) })
	mux.HandleFunc("POST /api/ask", s.ask)
	mux.HandleFunc("GET /api/companies", s.companies)
	return mux
}

// toolRoutes is the owner's side: hand-grading answers and hand-labelling releases.
func (s *server) toolRoutes() http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /{$}", http.RedirectHandler("/grade", http.StatusFound))
	mux.HandleFunc("GET /style.css", page("style.css"))
	mux.HandleFunc("GET /grade", page("grade.html"))
	mux.HandleFunc("GET /api/grading", s.gradingRows)
	mux.HandleFunc("POST /api/grading/{id}", s.grade)
	mux.HandleFunc("GET /label", page("label.html"))
	mux.HandleFunc("GET /api/labels", s.labelRows)
	mux.HandleFunc("POST /api/labels/{id}", s.setLabel)
	mux.HandleFunc("GET /api/labels/{id}/doc", s.labelDoc)
	return mux
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "listen address of the public site")
	toolsPort := flag.Int("tools-port", 8079, "port for the private grading and labelling pages, always on 127.0.0.1")
	worker := flag.String("worker", "http://127.0.0.1:8001", "answer worker URL")
	gradingPath := flag.String("grading", "reports/04_answers_for_grading.csv", "grading sheet to read and write")
	labelsPath := flag.String("labels", "eval/labels/guidance.csv", "guidance label sheet to read and write")
	dataDir := flag.String("data", "data", "directory holding the raw documents")
	questionsPath := flag.String("questions", "eval/questions/heldout.jsonl", "questions shown next to each graded answer")
	watched := flag.String("watched", "eval/universe/sp500_current.tickers,eval/universe/india.tickers", "files of companies the watcher follows")
	flag.Parse()

	qs, err := loadQuestions(*questionsPath)
	if err != nil {
		log.Fatalf("questions: %v", err)
	}
	s := &server{
		worker:  strings.TrimRight(*worker, "/"),
		client:  &http.Client{Timeout: 5 * time.Minute}, // local 7B model on a laptop: answers can take a minute
		grading: &gradingSheet{path: *gradingPath, questions: qs},
		labels:  &labelSheet{path: *labelsPath, dataDir: *dataDir},
		asks:    &allowance{n: 10, window: time.Minute},
		watched: *watched,
	}
	if url := os.Getenv("DATABASE_URL"); url != "" {
		if s.db, err = pgxpool.New(context.Background(), url); err != nil {
			log.Fatalf("db: %v", err)
		}
	}
	tools := fmt.Sprintf("127.0.0.1:%d", *toolsPort)
	log.Printf("Signal Desk on http://%s  (private: http://%s/grade and /label)", *addr, tools)
	serve := func(addr string, h http.Handler) {
		log.Fatal((&http.Server{Addr: addr, Handler: guard(h), ReadHeaderTimeout: 10 * time.Second}).ListenAndServe())
	}
	go serve(tools, s.toolRoutes())
	serve(*addr, s.routes())
}
