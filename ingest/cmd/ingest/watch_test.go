package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"signaldesk/ingest/internal/edgar"
	"signaldesk/ingest/internal/store"
	"signaldesk/ingest/internal/testdb"
)

// fakeSEC publishes earnings 8-Ks over time. Its feed is so short that filings fall off the end while
// the watcher is down, and one request in ten fails.
type fakeSEC struct {
	mu   sync.Mutex
	all  []edgar.Filing // oldest first
	rng  *rand.Rand
	seen map[string]int
}

const fakeFeedDepth = 4

func fakeCIK(i int) string { return fmt.Sprintf("%010d", 1000+i) }

func (f *fakeSEC) publish(n, companies int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	now := time.Now().UTC().Truncate(time.Second)
	f.all = append(f.all, edgar.Filing{CIK: fakeCIK(n % companies), AcceptanceDateTime: &now,
		AccessionNumber: fmt.Sprintf("0000000001-26-%06d", n)})
}

func (f *fakeSEC) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.rng.Intn(10) == 0 {
		http.Error(w, "try later", http.StatusServiceUnavailable)
		return
	}
	switch p := r.URL.Path; {
	case strings.HasPrefix(p, "/cgi-bin/browse-edgar"):
		fmt.Fprint(w, `<feed xmlns="http://www.w3.org/2005/Atom">`)
		if r.URL.Query().Get("start") == "0" {
			for i := len(f.all) - 1; i >= max(0, len(f.all)-fakeFeedDepth); i-- {
				e := f.all[i]
				// A co-registrant we do not follow is listed first under the same accession number.
				for _, cik := range []string{"0000999999", e.CIK} {
					fmt.Fprintf(w, `<entry><title>8-K - Co %s (%s) (Filer)</title><summary>&lt;b&gt;Filed:&lt;/b&gt; %s Item 2.02: Results</summary>`+
						`<updated>%s</updated><category term="8-K"/><id>urn:accession-number=%s</id></entry>`, cik, cik,
						e.AcceptanceDateTime.Format("2006-01-02"), e.AcceptanceDateTime.Format(time.RFC3339), e.AccessionNumber)
				}
			}
		}
		fmt.Fprint(w, `</feed>`)
	case strings.HasPrefix(p, "/submissions/CIK"):
		cik := strings.TrimSuffix(strings.TrimPrefix(p, "/submissions/CIK"), ".json")
		cols := map[string][]string{}
		for _, e := range f.all {
			if e.CIK == cik {
				for k, v := range map[string]string{"accessionNumber": e.AccessionNumber, "form": "8-K", "items": "2.02",
					"filingDate": e.AcceptanceDateTime.Format("2006-01-02"), "primaryDocument": "a.htm",
					"acceptanceDateTime": e.AcceptanceDateTime.Format(time.RFC3339)} {
					cols[k] = append(cols[k], v)
				}
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"cik": cik, "name": "Co " + cik,
			"filings": map[string]any{"recent": cols}})
	case strings.HasSuffix(p, "-index.htm"):
		fmt.Fprint(w, `<div class="infoHead">Accepted</div><div class="info">2026-01-05 16:05:00</div>`+
			`<table summary="Document Format Files"><tr><td>1</td><td></td><td><a href="/x/ex.htm">ex.htm</a></td><td>EX-99.1</td></tr></table>`)
	default:
		f.seen[p]++
		fmt.Fprintf(w, "<p>Release %s</p>", p) // unique, as documents are de-duplicated by content
	}
}

type toHost struct{ host string }

func (t toHost) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.URL.Scheme, r.URL.Host = "http", t.host
	return http.DefaultTransport.RoundTrip(r)
}

// TestMain lets the test binary run as the watcher itself, so the crash test can kill a real process.
func TestMain(m *testing.M) {
	host := os.Getenv("WATCH_TEST_SEC")
	if host == "" {
		os.Exit(m.Run())
	}
	ctx := context.Background()
	c, err := edgar.NewClient("test test@example.com")
	if err != nil {
		panic(err)
	}
	c.HTTP.Transport = toHost{host}
	st, err := store.Open(ctx, os.Getenv("WATCH_TEST_DB"))
	if err != nil {
		panic(err)
	}
	follow := map[string]string{}
	for i := range crashCompanies {
		follow[fakeCIK(i)] = fmt.Sprintf("T%d", i)
	}
	w := newWatcher(c, st, os.Getenv("WATCH_TEST_DATA"), follow)
	w.every, w.overlap, w.lease, w.retry = 200*time.Millisecond, time.Second, 4*time.Second, 200*time.Millisecond
	w.run(ctx)
}

const (
	crashCompanies = 4
	crashFilings   = 40
)

// The promise: kill -9 the watcher as often as you like, and every filing is stored exactly once.
func TestWatcherSurvivesBeingKilled(t *testing.T) {
	db, dbURL := testdb.New(t)
	ctx := context.Background()
	defer db.Close(ctx)
	seed := time.Now().UnixNano()
	t.Logf("seed %d", seed)
	rng := rand.New(rand.NewSource(seed))
	sec := &fakeSEC{rng: rand.New(rand.NewSource(seed + 1)), seen: map[string]int{}}
	srv := httptest.NewServer(sec)
	defer srv.Close()
	data := t.TempDir()

	start := func() *exec.Cmd {
		cmd := exec.Command(os.Args[0])
		cmd.Env = append(os.Environ(), "WATCH_TEST_SEC="+strings.TrimPrefix(srv.URL, "http://"),
			"WATCH_TEST_DB="+dbURL, "WATCH_TEST_DATA="+data)
		if testing.Verbose() {
			cmd.Stderr = os.Stderr
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		return cmd
	}
	kill := func(cmd *exec.Cmd) { _ = cmd.Process.Kill(); _ = cmd.Wait() }

	kills := 0
	for n := 0; n < crashFilings; kills++ {
		cmd := start()
		for end := time.Now().Add(time.Duration(200+rng.Intn(1300)) * time.Millisecond); time.Now().Before(end); {
			if n < crashFilings {
				sec.publish(n, crashCompanies)
				n++
			}
			time.Sleep(time.Duration(rng.Intn(800)) * time.Millisecond)
		}
		kill(cmd)
		for range min(rng.Intn(6), crashFilings-n) { // published while the watcher is down
			sec.publish(n, crashCompanies)
			n++
		}
	}

	last := start()
	defer kill(last)
	var done, other, docs, swept int
	for deadline := time.Now().Add(60 * time.Second); time.Now().Before(deadline); time.Sleep(200 * time.Millisecond) {
		if err := db.QueryRow(ctx, `SELECT count(*) FILTER (WHERE status = 'done'), count(*) FILTER (WHERE status <> 'done'),
			count(*) FILTER (WHERE seen_by = 'sweep') FROM filings`).Scan(&done, &other, &swept); err != nil {
			t.Fatal(err)
		}
		if done == crashFilings {
			break
		}
	}
	if err := db.QueryRow(ctx, `SELECT count(*) FROM documents`).Scan(&docs); err != nil {
		t.Fatal(err)
	}
	t.Logf("killed %d times; %d of %d filings were found by a sweep", kills, swept, crashFilings)
	if done != crashFilings || other != 0 || docs != crashFilings {
		t.Fatalf("done %d, not done %d, documents %d; want %d, 0, %d", done, other, docs, crashFilings, crashFilings)
	}
	if swept == 0 {
		t.Error("no filing fell off the feed, so the sweep was not tested")
	}
}

// The hourly job of the public site: one look stores everything new and stops, and says so when it could not.
func TestCatchUpStoresEverythingOnce(t *testing.T) {
	db, dbURL := testdb.New(t)
	ctx := context.Background()
	defer db.Close(ctx)
	sec := &fakeSEC{rng: rand.New(rand.NewSource(1)), seen: map[string]int{}}
	srv := httptest.NewServer(sec)
	defer srv.Close()
	c, err := edgar.NewClient("test test@example.com")
	if err != nil {
		t.Fatal(err)
	}
	c.HTTP.Transport = toHost{strings.TrimPrefix(srv.URL, "http://")}
	st, err := store.Open(ctx, dbURL)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	follow := map[string]string{}
	for i := range crashCompanies {
		follow[fakeCIK(i)] = fmt.Sprintf("T%d", i)
	}
	for n := range 6 {
		sec.publish(n, crashCompanies)
	}
	w := newWatcher(c, st, t.TempDir(), follow)
	w.retry = 50 * time.Millisecond
	if err := w.catchUp(ctx); err != nil {
		t.Fatal(err)
	}
	var docs int
	if err := db.QueryRow(ctx, `SELECT count(*) FROM documents`).Scan(&docs); err != nil || docs != 6 {
		t.Fatalf("stored %d of 6 (%v)", docs, err)
	}
	if _, err := db.Exec(ctx, `UPDATE filings SET status = 'failed' WHERE accession_no = (SELECT min(accession_no) FROM filings)`); err != nil {
		t.Fatal(err)
	}
	if err := w.catchUp(ctx); err == nil {
		t.Fatal("a filing it gave up on went unreported")
	}
}
