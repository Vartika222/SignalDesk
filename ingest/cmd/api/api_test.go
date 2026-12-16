package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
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

func TestAskForwardsToWorker(t *testing.T) {
	var got map[string]any
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewDecoder(r.Body).Decode(&got)
		w.Write([]byte(`{"status":"answered"}`))
	}))
	defer worker.Close()
	s := &server{worker: worker.URL, client: worker.Client(), grading: newSheet(t)}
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

	for _, path := range []string{"/", "/grade"} {
		resp, _ = http.Get(srv.URL + path)
		if resp.StatusCode != 200 {
			t.Fatalf("%s: %d", path, resp.StatusCode)
		}
	}
}
