package edgar

import "testing"

// Trimmed from the real feed, 23 Dec 2026, plus one unreadable entry. "\xe9" is ISO-8859-1.
const feedFixture = `<?xml version="1.0" encoding="ISO-8859-1" ?>
<feed xmlns="http://www.w3.org/2005/Atom">
<title>Latest Filings - Wed, 23 Dec 2026 13:22:13 EST</title>
<updated>2026-12-23T13:22:13-05:00</updated>
<entry>
<title>8-K - Caf` + "\xe9" + ` (Holdings) &amp; Co (0000020212) (Filer)</title>
<summary type="html">
 &lt;b&gt;Filed:&lt;/b&gt; 2026-12-24 &lt;b&gt;AccNo:&lt;/b&gt; 0000020212-26-000093 &lt;b&gt;Size:&lt;/b&gt; 198 KB
&lt;br&gt;Item 2.02: Results of Operations and Financial Condition
&lt;br&gt;Item 9.01: Financial Statements and Exhibits
</summary>
<updated>2026-12-23T18:03:15-05:00</updated>
<category scheme="https://www.sec.gov/" label="form type" term="8-K"/>
<id>urn:tag:sec.gov,2008:accession-number=0000020212-26-000093</id>
</entry><entry>
<title>something else</title><updated>2026-12-23T13:03:15-05:00</updated><id>x</id>
</entry></feed>`

func TestParseFeed(t *testing.T) {
	got, err := ParseFeed([]byte(feedFixture))
	if err == nil {
		t.Error("the unreadable entry was not reported")
	}
	if len(got) != 1 {
		t.Fatalf("entries = %d, want 1", len(got))
	}
	e := got[0]
	if e.Company != "Café (Holdings) & Co" || e.CIK != "0000020212" || e.Form != "8-K" ||
		e.AccessionNumber != "0000020212-26-000093" || !e.HasItem("2.02") || e.HasItem("7.01") {
		t.Errorf("entry = %+v", e)
	}
	if s := e.AcceptanceDateTime.UTC().Format("2006-01-02 15:04:05"); s != "2026-12-23 23:03:15" {
		t.Errorf("accepted %s UTC", s)
	}
	if s := e.FilingDate.Format("2006-01-02"); s != "2026-12-24" {
		t.Errorf("filed %s", s)
	}
}

func TestParseFeedRejectsAnErrorPage(t *testing.T) {
	if _, err := ParseFeed([]byte("<html><body>Request Rate Threshold Exceeded</body></html>")); err == nil {
		t.Fatal("an HTML page was accepted as a feed")
	}
}
