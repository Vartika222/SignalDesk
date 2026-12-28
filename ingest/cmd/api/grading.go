package main

import (
	"bufio"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
)

// gradingSheet is the CSV notebook 03 exports. The page writes only the "faithful", "correct"
// and "note" columns; every other cell is written back byte for byte as it was read.
type gradingSheet struct {
	mu        sync.Mutex
	path      string
	questions map[string]question
}

type question struct {
	ID         string `json:"id"`
	Text       string `json:"text"`
	Ticker     string `json:"ticker"`
	GoldAnswer string `json:"gold_answer"`
	Gold       []struct {
		Quote string `json:"quote"`
	} `json:"gold"`
}

// loadQuestions reads the questions JSONL, skipping the // comment lines it starts with.
func loadQuestions(path string) (map[string]question, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	out := map[string]question{}
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "//") {
			continue
		}
		var q question
		if err := json.Unmarshal([]byte(line), &q); err != nil {
			return nil, fmt.Errorf("%s: %w", path, err)
		}
		out[q.ID] = q
	}
	return out, sc.Err()
}

func (g *gradingSheet) read() ([]string, [][]string, error) { return readSheet(g.path) }

// readSheet reads a whole CSV; the first row is the header.
func readSheet(path string) ([]string, [][]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	defer f.Close()
	rows, err := csv.NewReader(f).ReadAll()
	if err != nil {
		return nil, nil, err
	}
	if len(rows) == 0 {
		return nil, nil, fmt.Errorf("%s is empty", path)
	}
	return rows[0], rows[1:], nil
}

// Rows returns every row as a map, joined with its question text and gold quotes.
func (g *gradingSheet) Rows() ([]map[string]any, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	header, rows, err := g.read()
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		m := map[string]any{}
		for i, h := range header {
			if i < len(r) {
				m[h] = r[i]
			}
		}
		if q, ok := g.questions[r[0]]; ok {
			quotes := make([]string, len(q.Gold))
			for i, gq := range q.Gold {
				quotes[i] = gq.Quote
			}
			m["question"], m["ticker"], m["gold_quotes"] = q.Text, q.Ticker, quotes
			if q.GoldAnswer != "" {
				m["gold_answer"] = q.GoldAnswer
			}
		}
		out = append(out, m)
	}
	return out, nil
}

// Grade sets one row's faithful/correct cells to "1", "0", "" (not graded) or, for faithful, "na".
// "note" takes any text; its column is added to the sheet with the first note.
func (g *gradingSheet) Grade(id string, cells map[string]string) error {
	for col, v := range cells {
		if col == "note" {
			continue
		}
		if col != "faithful" && col != "correct" {
			return fmt.Errorf("column %q is not gradable", col)
		}
		ok := v == "1" || v == "0" || v == "" || (col == "faithful" && v == "na") // na: no claims to check
		if !ok {
			return fmt.Errorf("%s must be 1, 0 or empty (faithful also takes na)", col)
		}
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	header, rows, err := g.read()
	if err != nil {
		return err
	}
	if _, ok := cells["note"]; ok && !slices.Contains(header, "note") {
		header = append(header, "note")
		for i := range rows {
			rows[i] = append(rows[i], "")
		}
	}
	return setCells(g.path, header, rows, id, cells)
}

// setCells writes cells into the row whose first column is id and saves the sheet. Every other cell
// is written back as it was read.
func setCells(path string, header []string, rows [][]string, id string, cells map[string]string) error {
	idx := map[string]int{}
	for i, h := range header {
		idx[h] = i
	}
	for col := range cells {
		if _, ok := idx[col]; !ok {
			return fmt.Errorf("sheet has no %q column", col)
		}
	}
	found := false
	for _, r := range rows {
		if r[0] == id {
			for col, v := range cells {
				r[idx[col]] = v
			}
			found = true
		}
	}
	if !found {
		return fmt.Errorf("no row %q", id)
	}
	// Write to a temp file and rename, so a crash mid-write never leaves a half-written sheet.
	tmp, err := os.CreateTemp(filepath.Dir(path), ".sheet-*.csv")
	if err != nil {
		return err
	}
	w := csv.NewWriter(tmp)
	if err := w.WriteAll(append([][]string{header}, rows...)); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return os.Rename(tmp.Name(), path)
}
