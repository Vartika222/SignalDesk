package main

import (
	"fmt"
	"path/filepath"
	"strings"
	"sync"
)

// labelSheet is eval/labels/guidance.csv: a random sample of earnings releases that a human labels
// with the guidance direction, before seeing any model output. The page writes label, quote and note.
type labelSheet struct {
	mu      sync.Mutex
	path    string
	dataDir string // raw documents live here; raw_path in the sheet is relative to it
}

// Same set as signaldesk.guidance.LABELS, plus "" for not labelled yet.
var guidanceLabels = map[string]bool{"raised": true, "lowered": true, "mixed": true, "maintained": true,
	"issued": true, "withdrawn": true, "none": true, "": true}

func (l *labelSheet) Rows() ([]map[string]string, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	header, rows, err := readSheet(l.path)
	if err != nil {
		return nil, err
	}
	out := make([]map[string]string, 0, len(rows))
	for _, r := range rows {
		m := map[string]string{}
		for i, h := range header {
			if i < len(r) && h != "raw_path" {
				m[h] = r[i]
			}
		}
		out = append(out, m)
	}
	return out, nil
}

// Set updates label, quote and/or note for one row. Setting a label also records who labelled it.
func (l *labelSheet) Set(id string, cells map[string]string) error {
	for col, v := range cells {
		switch col {
		case "label":
			if !guidanceLabels[v] {
				return fmt.Errorf("unknown label %q", v)
			}
		case "quote", "note":
			if len(v) > 2000 {
				return fmt.Errorf("%s is longer than 2000 characters", col)
			}
		default:
			return fmt.Errorf("column %q is not editable", col)
		}
	}
	if v, ok := cells["label"]; ok {
		cells["labelled_by"] = map[bool]string{true: "", false: "human"}[v == ""]
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	header, rows, err := readSheet(l.path)
	if err != nil {
		return err
	}
	return setCells(l.path, header, rows, id, cells)
}

// DocPath is the local file of a row's press release. Only paths inside dataDir are served.
func (l *labelSheet) DocPath(id string) (string, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	header, rows, err := readSheet(l.path)
	if err != nil {
		return "", err
	}
	col := -1
	for i, h := range header {
		if h == "raw_path" {
			col = i
		}
	}
	for _, r := range rows {
		if r[0] == id && col >= 0 && col < len(r) {
			root, err := filepath.Abs(l.dataDir)
			if err != nil {
				return "", err
			}
			p := filepath.Join(root, filepath.Clean("/"+r[col]))
			if !strings.HasPrefix(p, root+string(filepath.Separator)) {
				return "", fmt.Errorf("row %q points outside the data directory", id)
			}
			return p, nil
		}
	}
	return "", fmt.Errorf("no row %q", id)
}
