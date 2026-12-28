package edgar

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"time"
)

// FeedPageSize is the most entries the SEC returns per page of its current-filings feed.
const FeedPageSize = 100

// FeedURL is one page of the SEC's list of newest filings of a form, newest first.
func FeedURL(form string, start int) string {
	return fmt.Sprintf("https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=%s&owner=include"+
		"&count=%d&start=%d&output=atom", form, FeedPageSize, start)
}

// FeedEntry is one filing in the feed. A filing with several registrants has one entry for each.
type FeedEntry struct {
	Filing  // CIK, AccessionNumber, Form, Items, FilingDate, AcceptanceDateTime
	Company string
}

var (
	reFeedTitle = regexp.MustCompile(`^\S+ - (.*) \((\d{10})\)`)
	reFeedItem  = regexp.MustCompile(`Item (\d+\.\d+)`)
	reFeedFiled = regexp.MustCompile(`Filed:</b>\s*(\d{4}-\d{2}-\d{2})`)
)

// ParseFeed reads one Atom page. Entries it cannot read are reported in the error next to the
// good ones, so one odd entry never hides the rest.
func ParseFeed(body []byte) ([]FeedEntry, error) {
	var feed struct {
		XMLName xml.Name `xml:"feed"`
		Entries []struct {
			Title    string `xml:"title"`
			Summary  string `xml:"summary"`
			Updated  string `xml:"updated"`
			ID       string `xml:"id"`
			Category struct {
				Term string `xml:"term,attr"`
			} `xml:"category"`
		} `xml:"entry"`
	}
	d := xml.NewDecoder(bytes.NewReader(body))
	d.CharsetReader = func(_ string, r io.Reader) (io.Reader, error) { // the SEC sends ISO-8859-1
		b, err := io.ReadAll(r)
		runes := make([]rune, len(b))
		for i, c := range b {
			runes[i] = rune(c)
		}
		return strings.NewReader(string(runes)), err
	}
	if err := d.Decode(&feed); err != nil {
		return nil, fmt.Errorf("feed: %w", err)
	}
	var out []FeedEntry
	var bad []error
	for _, e := range feed.Entries {
		_, accession, _ := strings.Cut(e.ID, "accession-number=")
		title := reFeedTitle.FindStringSubmatch(e.Title)
		filed := reFeedFiled.FindStringSubmatch(e.Summary)
		accepted, err := time.Parse(time.RFC3339, e.Updated)
		if accession == "" || title == nil || filed == nil || err != nil {
			bad = append(bad, fmt.Errorf("feed: unreadable entry %q %q", e.Title, e.ID))
			continue
		}
		day, err := time.Parse("2006-01-02", filed[1])
		if err != nil {
			bad = append(bad, fmt.Errorf("feed: %q: %w", e.Title, err))
			continue
		}
		var items []string
		for _, m := range reFeedItem.FindAllStringSubmatch(e.Summary, -1) {
			items = append(items, m[1])
		}
		out = append(out, FeedEntry{Company: title[1], Filing: Filing{
			CIK: title[2], AccessionNumber: accession, Form: e.Category.Term,
			Items: strings.Join(items, ","), FilingDate: day, AcceptanceDateTime: &accepted,
		}})
	}
	return out, errors.Join(bad...)
}
