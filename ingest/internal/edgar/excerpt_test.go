package edgar

import (
	"strings"
	"testing"
)

func TestExcerpt(t *testing.T) {
	const title = `<td><b>Item&#8201;5.02.</b></td><td>Departure of Directors or Certain Officers; Election of Directors; Appointment of Certain Officers.</td>`
	doc := []byte(`<style>p{color:red}</style><p>Item 8.01 Other Events.</p><p>The Company also held a barbecue that was attended by many people.</p>` + title +
		`<p>The information set forth under Item 8.01 is incorporated by reference into this Item, as if it had been written here.</p>
		<p>(b) On December 18, 2026, Acme&#8217;s Chief Financial Officer, Jane Doe
		(the &#8220;Executive&#8221;), notified Acme that she will retire.</p><p>Item 9.01 Exhibits</p>`)
	if got := Excerpt(doc, "8.01,5.02,9.01"); got != "Acme’s Chief Financial Officer, Jane Doe, notified Acme that she will retire." {
		t.Errorf("got %q", got)
	}
	if got := Excerpt(doc, "1.01,8.01"); !strings.HasPrefix(got, "The Company also held") {
		t.Errorf("nothing under the first subject, so the next: %q", got)
	}
	if got := Excerpt([]byte("<p>Item 5.02 "+strings.Repeat("é ", 40)+"</p><p>It was "+strings.Repeat("très ", 100)+"long.</p>"), "5.02"); !strings.HasSuffix(got, "très…") || len([]rune(got)) > excerptLen+1 {
		t.Errorf("cut between words: %q", got)
	}
	if got := Excerpt(doc, "5.07,9.01"); got != "" {
		t.Errorf("made up %q", got)
	}
}
