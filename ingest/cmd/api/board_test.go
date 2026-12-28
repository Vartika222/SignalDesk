package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"signaldesk/ingest/internal/testdb"
)

func TestBoard(t *testing.T) {
	db, url := testdb.New(t)
	ctx := context.Background()
	if _, err := db.Exec(ctx, `
		INSERT INTO companies (id, cik, ticker, name) VALUES (1, '01', 'AAA', 'Aaa Inc'), (2, '02', 'BBB', 'Bbb Inc');
		INSERT INTO documents (id, company_id, accession_no, form, doc_kind, file_name, source_url, filed_date,
			accepted_at, published_at, content_hash, raw_path, raw_bytes)
		SELECT id, co, acc, '8-K', CASE acc WHEN 'a-1' THEN 'primary' ELSE 'ex99_1' END, 'x', -- a-1 has no exhibit
			 'https://www.sec.gov/x', '2026-10-29', at, at, acc, 'x', 1
		FROM (VALUES (1, 1, 'a-1', '2026-10-29 04:00:00+00'::timestamptz), -- midnight in New York: in
			(2, 2, 'b-1', '2026-10-30 03:59:59+00'), -- a second before the next midnight: in
			(3, 2, 'b-2', '2026-10-30 04:00:00+00')) v(id, co, acc, at); -- the next day: out
		INSERT INTO signals (document_id, kind, extractor, value, quote, quote_check, published_at) VALUES
			(1, 'guidance_direction', 'live-v2/m', 'raised', 'We raise.', 'exact', now()),
			(2, 'guidance_direction', 'live-v1/m', 'lowered', 'Old rule.', 'exact', now());
		INSERT INTO filings (accession_no, cik, company, items, filed_date, accepted_at, first_seen_at, seen_by, live, status) VALUES
			('a-1', '01', 'AAA', '2.02', '2026-10-29', '2026-10-29 04:00:00+00', '2026-10-29 04:00:30+00', 'feed', true, 'done'),
			('c-1', '03', 'New Co', '2.02', '2026-10-29', '2026-10-29 05:00:00+00', '2026-10-29 06:00:00+00', 'sweep', false, 'queued'),
			('d-1', '04', 'Not followed', '8.01', '2026-10-29', now(), now(), 'feed', true, 'ignored'),
			('0-e', '02', 'BBB', '5.02,9.01', now(), now(), now() + interval '9 s', 'feed', true, 'ignored'),
			('0-z', '05', 'EEE CORP', '5.02', now(), now(), now(), 'feed', true, 'done'), -- not in companies yet
			('0-n', '02', 'BBB', '9.01', now(), now(), now(), 'feed', true, 'ignored');
		INSERT INTO filings (accession_no, form, cik, company, items, filed_date, accepted_at, seen_by, live, status) VALUES
			('0-t', '4', '99', 'The seller', '', now(), now() - interval '1 h', 'feed', false, 'done'),
			('0-g', '4', '99', 'A grant', '', now(), now(), 'feed', false, 'done');
		INSERT INTO insider_trades VALUES ('0-t', 'sell', '02', 'Doe Jane', 'CEO', 10, 50, true)`); err != nil {
		t.Fatal(err)
	}
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	s := &server{db: pool, watched: filepath.Join(t.TempDir(), "watched.tickers")}
	watch := func(list string) {
		if err := os.WriteFile(s.watched, []byte(list), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	watch("BBB 02  # Bbb\n")

	var events []event
	get := func(path string, code int) []release {
		t.Helper()
		w := httptest.NewRecorder()
		s.routes().ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != code {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		var out struct {
			Releases []release
			Events   []event
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		events = out.Events
		return out.Releases
	}

	day := get("/api/board?day=2026-10-29", 200)
	if len(day) != 2 || day[0].Accession != "b-1" || day[1].Accession != "a-1" {
		t.Fatalf("one US day, newest first: %+v", day)
	}
	if day[0].Label != nil || day[1].Label == nil || *day[1].Label != "raised" {
		t.Fatalf("only the current version's labels may show: %+v", day)
	}
	now := get("/api/board", 200)
	if len(now) != 2 || now[0].Company != "New Co" || now[0].Ticker != nil || now[0].SecondsLag != nil {
		t.Fatalf("live, newest first, unknown company kept: %+v", now)
	}
	if now[1].Label == nil || now[1].SecondsLag == nil || *now[1].SecondsLag != 30 {
		t.Fatalf("live row: %+v", now[1])
	}
	if len(events) != 2 || events[0].ID != "0-e" || *events[0].Items != "5.02,9.01" || *events[0].SecondsLag != 9 ||
		events[1].ID != "0-t-sell" || *events[1].Ticker != "BBB" || events[1].Company != "Bbb" || !*events[1].Planned {
		t.Fatalf("announcements and trades of watched companies only: %+v", events)
	}
	watch("# S&P 500\nAAA 01  # Aaa\nAAA.B 01  # Aaa\nBBB 02  # Bbb\n")
	if tape := get("/api/tape", 200); len(tape) != 1 || tape[0].Accession != "a-1" || tape[0].Company != "Aaa" {
		t.Fatalf("the tape holds releases with a current label only: %+v", tape)
	}
	watch("BBB 02  # Bbb\n")
	if tape := get("/api/tape", 200); len(tape) != 0 {
		t.Fatalf("a company nobody watches is on the tape: %+v", tape)
	}
	watch("EEE 05  # Eee\n")
	if get("/api/board", 200); len(events) != 1 || events[0].Ticker == nil || *events[0].Ticker != "EEE" || events[0].Company != "Eee" {
		t.Fatalf("a watched company's first event has its ticker: %+v", events)
	}
	get("/api/board?day=yesterday", 400)
}
