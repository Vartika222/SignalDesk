package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestValidate(t *testing.T) {
	ok := askRequest{Question: " What were net sales? ", Tickers: []string{"AAPL", "BRK.B"}, AsOf: "2026-06-30"}
	body, err := ok.validate()
	if err != nil {
		t.Fatal(err)
	}
	if body["question"] != "What were net sales?" || body["as_of"] != "2026-06-30T23:59:59Z" {
		t.Fatalf("got %v", body)
	}
	bad := []askRequest{
		{Question: ""},
		{Question: strings.Repeat("x", 501)},
		{Question: "q", Tickers: []string{"aapl"}},
		{Question: "q", Tickers: []string{"AAPL; DROP"}},
		{Question: "q", AsOf: "30/06/2026"},
	}
	for _, r := range bad {
		if _, err := r.validate(); err == nil {
			t.Errorf("expected error for %+v", r)
		}
	}
}

const sheet = "id,answer,quotes,faithful,correct\n" +
	"ho-01,\"Net sales were $478,834M.\",\"2026 | 2025\nTotal | $478,834\",,\n" +
	"cna-01,No answer.,,,\n"

func newSheet(t *testing.T) *gradingSheet {
	p := filepath.Join(t.TempDir(), "g.csv")
	if err := os.WriteFile(p, []byte(sheet), 0o644); err != nil {
		t.Fatal(err)
	}
	return &gradingSheet{path: p, questions: map[string]question{"ho-01": {ID: "ho-01", Text: "Net sales?"}}}
}

func TestGradeKeepsOtherCells(t *testing.T) {
	g := newSheet(t)
	if err := g.Grade("ho-01", map[string]string{"faithful": "1", "correct": "0"}); err != nil {
		t.Fatal(err)
	}
	if err := g.Grade("cna-01", map[string]string{"faithful": "na"}); err != nil {
		t.Fatal(err)
	}
	rows, err := g.Rows()
	if err != nil {
		t.Fatal(err)
	}
	if rows[0]["quotes"] != "2026 | 2025\nTotal | $478,834" || rows[0]["faithful"] != "1" || rows[0]["correct"] != "0" {
		t.Fatalf("row 0: %v", rows[0])
	}
	if rows[0]["question"] != "Net sales?" || rows[1]["faithful"] != "na" {
		t.Fatalf("rows: %v", rows)
	}
}

func TestGradeRejects(t *testing.T) {
	g := newSheet(t)
	for _, c := range []struct {
		id    string
		cells map[string]string
	}{
		{"ho-01", map[string]string{"answer": "1"}},   // not a grade column
		{"ho-01", map[string]string{"correct": "na"}}, // na is for faithful only
		{"ho-01", map[string]string{"faithful": "yes"}},
		{"ho-99", map[string]string{"faithful": "1"}},
	} {
		if err := g.Grade(c.id, c.cells); err == nil {
			t.Errorf("expected error for %v", c)
		}
	}
	b, _ := os.ReadFile(g.path)
	if string(b) != sheet {
		t.Fatal("a rejected grade changed the file")
	}
}

func TestNoteAddsItsColumnOnce(t *testing.T) {
	g := newSheet(t)
	before, was, _ := g.read()
	note := "not sure, \"FY\"\nor quarter?"
	for _, n := range []string{"first", note} {
		if err := g.Grade("ho-01", map[string]string{"note": n}); err != nil {
			t.Fatal(err)
		}
	}
	header, rows, err := g.read()
	if err != nil || len(header) != len(before)+1 || header[len(before)] != "note" {
		t.Fatalf("header %v %v", header, err)
	}
	for i, r := range rows {
		want := ""
		if r[0] == "ho-01" {
			want = note
		}
		if r[len(before)] != want || !slices.Equal(r[:len(before)], was[i]) {
			t.Errorf("row %v", r)
		}
	}
}

// The sheet contract shared with tests/test_grading.py: grade the sheet notebook 03 exports and the
// bytes must match what the Python summary is tested against. UPDATE_GOLDEN=1 rewrites graded.csv.
func TestGradingContractWithPython(t *testing.T) {
	fix := filepath.Join("..", "..", "..", "tests", "fixtures", "grading")
	src, err := os.ReadFile(filepath.Join(fix, "ungraded.csv"))
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(t.TempDir(), "g.csv")
	os.WriteFile(p, src, 0o644)
	g := &gradingSheet{path: p}
	for id, cells := range map[string]map[string]string{
		"ho-01":  {"faithful": "1", "correct": "1"},
		"ho-02":  {"faithful": "0"},
		"cna-01": {"faithful": "na", "correct": "1"},
	} {
		if err := g.Grade(id, cells); err != nil {
			t.Fatal(err)
		}
	}
	got, _ := os.ReadFile(p)
	golden := filepath.Join(fix, "graded.csv")
	if os.Getenv("UPDATE_GOLDEN") != "" {
		os.WriteFile(golden, got, 0o644)
	}
	want, err := os.ReadFile(golden)
	if err != nil || string(got) != string(want) {
		t.Fatalf("graded sheet changed (err %v):\n%s", err, got)
	}
}

func TestAskForwardsToWorker(t *testing.T) {
	var got map[string]any
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewDecoder(r.Body).Decode(&got)
		w.Write([]byte(`{"status":"answered"}`))
	}))
	defer worker.Close()
	s := &server{worker: worker.URL, client: worker.Client(), grading: newSheet(t), asks: &allowance{n: 2, window: time.Minute}}
	srv := httptest.NewServer(s.routes())
	defer srv.Close()

	resp, err := http.Post(srv.URL+"/api/ask", "application/json", strings.NewReader(`{"question":"q","tickers":["AAPL"]}`))
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 || string(b) != `{"status":"answered"}` || got["question"] != "q" {
		t.Fatalf("%d %s %v", resp.StatusCode, b, got)
	}

	resp, _ = http.Post(srv.URL+"/api/ask", "application/json", strings.NewReader(`{"question":""}`))
	if resp.StatusCode != 400 {
		t.Fatalf("empty question: %d", resp.StatusCode)
	}

	worker.Close()
	resp, _ = http.Post(srv.URL+"/api/ask", "application/json", strings.NewReader(`{"question":"q"}`))
	if resp.StatusCode != 502 {
		t.Fatalf("worker down: %d", resp.StatusCode)
	}
	resp, _ = http.Post(srv.URL+"/api/ask", "application/json", strings.NewReader(`{"question":"q"}`))
	if resp.StatusCode != 429 {
		t.Fatalf("a third question within the minute: %d", resp.StatusCode)
	}

	for _, path := range []string{"/", "/terminal", "/company/JBL", "/dashboard", "/ask", "/style.css"} {
		resp, _ = http.Get(srv.URL + path)
		if resp.StatusCode != 200 {
			t.Fatalf("%s: %d", path, resp.StatusCode)
		}
	}
}

// Visitors must never reach the owner's grading and labelling pages, or the data behind them.
func TestToolsArePrivate(t *testing.T) {
	s := &server{grading: newSheet(t), labels: &labelSheet{path: "none.csv"}}
	code := func(h http.Handler, method, path string) int {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader("{}")))
		return w.Code
	}
	for _, r := range [][2]string{{"GET", "/grade"}, {"GET", "/label"}, {"GET", "/api/grading"}, {"POST", "/api/grading/ho-01"},
		{"GET", "/api/labels"}, {"POST", "/api/labels/g-001"}, {"GET", "/api/labels/g-001/doc"}} {
		if c := code(s.routes(), r[0], r[1]); c != 404 {
			t.Errorf("public %s %s: %d, want 404", r[0], r[1], c)
		}
	}
	for _, path := range []string{"/grade", "/label", "/style.css", "/api/grading"} {
		if c := code(s.toolRoutes(), "GET", path); c != 200 {
			t.Errorf("private %s: %d", path, c)
		}
	}
}

func TestLabelSheet(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "labels.csv")
	os.WriteFile(path, []byte("id,split,raw_path,label,quote,note,labelled_by\n"+
		"g-001,dev,raw/a.htm,,,,\ng-002,dev,../../etc/passwd,,,,\n"), 0o644)
	os.MkdirAll(filepath.Join(dir, "data", "raw"), 0o755)
	l := &labelSheet{path: path, dataDir: filepath.Join(dir, "data")}

	if err := l.Set("g-001", map[string]string{"label": "raised", "quote": "We raise our outlook, a \"big\" day"}); err != nil {
		t.Fatal(err)
	}
	rows, _ := l.Rows()
	if r := rows[0]; r["label"] != "raised" || r["labelled_by"] != "human" || r["quote"] != "We raise our outlook, a \"big\" day" {
		t.Errorf("row = %v", r)
	}
	if _, ok := rows[0]["raw_path"]; ok {
		t.Error("raw_path should not be sent to the page")
	}
	l.Set("g-001", map[string]string{"label": ""})
	if rows, _ = l.Rows(); rows[0]["labelled_by"] != "" || rows[0]["quote"] == "" {
		t.Errorf("clearing the label: %v", rows[0])
	}
	for _, bad := range []map[string]string{{"label": "up"}, {"split": "heldout"}, {"note": strings.Repeat("x", 2001)}} {
		if err := l.Set("g-001", bad); err == nil {
			t.Errorf("%v: want error", bad)
		}
	}
	if p, err := l.DocPath("g-001"); err != nil || p != filepath.Join(dir, "data", "raw", "a.htm") {
		t.Errorf("DocPath = %q, %v", p, err)
	}
	// "../../etc/passwd" is cleaned to stay inside the data directory.
	if p, _ := l.DocPath("g-002"); !strings.HasPrefix(p, filepath.Join(dir, "data")+string(filepath.Separator)) {
		t.Errorf("DocPath escaped the data dir: %q", p)
	}
}

func TestGuard(t *testing.T) {
	s := &server{asks: &allowance{n: 1, window: time.Minute}}
	call := func(h http.Handler, method, path, host string, header ...string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader("{}"))
		r.Host = host
		for i := 0; i < len(header); i += 2 {
			r.Header.Set(header[i], header[i+1])
		}
		w := httptest.NewRecorder()
		guard(h).ServeHTTP(w, r)
		return w
	}
	for _, path := range []string{"/admin", "/admin/", "/grade", "/label", "/api/grading", "/api/labels", "/api/admin", "/api/users", "/.env", "/board/", "/board/../.env"} {
		if w := call(s.routes(), "GET", path, "localhost:8080"); w.Code < 300 && !strings.Contains(w.Body.String(), "\"root\"") || w.Code == 200 {
			t.Errorf("the public site answers %s: %d", path, w.Code)
		}
	}
	if w := call(s.routes(), "GET", "/healthz", "localhost:8080"); w.Code != 200 || w.Header().Get("X-Frame-Options") == "" {
		t.Errorf("own page: %d %v", w.Code, w.Header())
	}
	if w := call(s.toolRoutes(), "GET", "/grade", "evil.example:8079"); w.Code != http.StatusMisdirectedRequest {
		t.Errorf("reached under another name: %d", w.Code)
	}
	for _, h := range [][]string{{"Sec-Fetch-Site", "cross-site"}, {"Origin", "https://evil.example"}} {
		if w := call(s.toolRoutes(), "POST", "/api/grading/h1", "127.0.0.1:8079", h...); w.Code != http.StatusForbidden {
			t.Errorf("another website changed a grade (%v): %d", h, w.Code)
		}
	}
}

func TestAllowance(t *testing.T) {
	a, now := allowance{n: 2, window: time.Minute}, time.Now()
	if !a.take(now) || !a.take(now) || a.take(now.Add(59*time.Second)) || !a.take(now.Add(time.Minute)) {
		t.Error("2 a minute")
	}
}
