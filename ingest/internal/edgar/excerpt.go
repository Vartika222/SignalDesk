package edgar

import (
	"html"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// itemOrder is which subject of an 8-K to quote when it has several: the most important first, as ITEMS in
// board/src/releases.js ranks them.
var itemOrder = strings.Fields("1.03 4.02 5.01 1.05 2.01 2.04 2.06 4.01 2.05 5.02 3.01 1.01 1.02 2.03 3.02 3.03 5.03 5.07 7.01 8.01")

var (
	reScript = regexp.MustCompile(`(?is)<(script|style|ix:header)\b.*?</(script|style|ix:header)>`)
	reBlock  = regexp.MustCompile(`(?i)</?(p|div|tr|table|br|li|h\d)\b[^>]*>`)
	reSpace  = regexp.MustCompile(`[\s\p{Zs}\x{200b}]+`)
	reItem   = regexp.MustCompile(`(?i)^\W*items?\s*(\d)\s*\.\s*(\d\d)`)
	// A sentence has a verb; an item's own title ("Departure of Directors or Certain Officers; …") has none.
	reVerb = regexp.MustCompile(`\b(was|were|is|are|has|have|had|will|entered|announced|issued|completed|appointed|elected|approved|notified|held|informed|adopted|closed|priced|granted|filed|amended|posted|published|provided|reported|resigned|declared|commenced|received|made|set|sold)\b`)
	// Sentences that only point elsewhere, or limit liability.
	reFiller = regexp.MustCompile(`(?i)incorporated\s+(herein\s+)?by\s+reference|set forth (in|under|above|below)|general instruction|explanatory note|not be deemed|cautionary|forward-looking`)
	// What the text opens with says little: "(b) On December 18, 2026, ", and names given in brackets.
	reLead    = regexp.MustCompile(`^(\([a-zA-Z0-9]{1,3}\)\s*)*((?i:as (?:previously )?(?:reported|disclosed|announced),? )?(?i:effective )?(?i:on|as of) [A-Z][a-z]+ \d{1,2}, \d{4}(\s*\([^)]*\))?,?\s*)?`)
	reDefined = regexp.MustCompile(`\s*\((?i:the|each|collectively|together|such|as|nyse|nasdaq|["“”'‘’])[^()]*\)`)
)

const excerptLen = 300

// paragraphs returns a filing's text, one paragraph a line.
func paragraphs(doc []byte) []string {
	s := reSpace.ReplaceAllString(reScript.ReplaceAllString(string(doc), ""), " ") // line breaks in the source mean nothing
	return strings.Split(html.UnescapeString(reTag.ReplaceAllString(reBlock.ReplaceAllString(s, "\n"), "")), "\n")
}

// Excerpt returns how an 8-K tells its most important subject: the first real sentences under that item, or
// under the next one, shortened. It is empty when none are found.
func Excerpt(doc []byte, items string) string {
	lines, have := paragraphs(doc), strings.Split(items, ",")
	for _, item := range itemOrder {
		if slices.Contains(have, item) {
			if text := under(item, lines); text != "" {
				return text
			}
		}
	}
	return ""
}

func under(item string, lines []string) string {
	inside := false
	for _, line := range lines {
		line = strings.TrimSpace(reSpace.ReplaceAllString(line, " "))
		if m := reItem.FindStringSubmatch(line); m != nil {
			inside = m[1]+"."+m[2] == item
			if _, text, ok := strings.Cut(line, ". On "); ok { // title and text in one paragraph
				line = "On " + text
			} else {
				continue
			}
		}
		if !inside || len(line) < 60 || !strings.ContainsAny(line[len(line)-3:], ".:;") || !reVerb.MatchString(line) || reFiller.MatchString(line[:min(len(line), 200)]) {
			continue
		}
		return shorten(line)
	}
	return ""
}

func shorten(line string) string {
	line = reDefined.ReplaceAllString(reLead.ReplaceAllString(line, ""), "")
	if r := []rune(line); len(r) > excerptLen {
		line = string(r[:excerptLen])
		if end := strings.LastIndex(line, " "); end > 0 { // a ruled line has no spaces
			line = line[:end]
		}
		line = strings.TrimRight(line, " ,;:(") + "…"
	}
	return capital(line)
}

func capital(s string) string {
	first, n := utf8.DecodeRuneInString(s)
	return string(unicode.ToUpper(first)) + s[n:]
}

var (
	reSubject = regexp.MustCompile(`^(?i:sub(?:ject)?)\s*[:.\-–]+\s*(.*)`)
	// Subjects that say nothing about the news.
	reVague = regexp.MustCompile(`(?i)^(general )?(disclosure|intimation|announcement|press release|outcome)?( of| for)?[. ]*$|regulation|SEBI|^$`)
	// "We wish to inform you that ", and letters that open with an earlier letter.
	reInform = regexp.MustCompile(`(?i)^(in (?:continuation|furtherance|reference|terms|compliance)[^,]*(?:, 20\d\d)?[^,]*, )?(?:(?:this is|we wish|we would like|please note|we hereby)\s*(?:to )?(?:further )?(?:inform|intimate|submit)?\s*(?:you )?(?:the exchanges? )?that )(?:today,? (?:i\.e\. )?(?:on )?[A-Z][a-z]+ \d+, \d{4},? )?(?:pursuant to[^,]*, )?`)
	reBoiler = regexp.MustCompile(`(?i)indicate by check|exact name of|securities exchange act|has made the below|hereby furnish|rule 101|is attached to this|at the below links|registered office|for the month|for your information|@|https?:|tel(ephone)?[.: ]|\bCIN\b`)
)

// LetterExcerpt returns the news in a 6-K, which is mostly a letter to the stock exchanges: its subject, if that
// says something, and the first real sentences. It is empty when none are found.
func LetterExcerpt(doc []byte) string {
	subject, wait := "", false
	for _, line := range paragraphs(doc) {
		line = strings.TrimSpace(reSpace.ReplaceAllString(line, " "))
		if m := reSubject.FindStringSubmatch(line); m != nil {
			subject, wait = m[1], m[1] == "" // sometimes it follows on its own line
			continue
		}
		if wait && line != "" {
			subject, wait = line, false
			continue
		}
		if len(line) < 60 || !reVerb.MatchString(line) || reBoiler.MatchString(line) || reFiller.MatchString(line[:min(len(line), 200)]) {
			continue
		}
		line = reInform.ReplaceAllString(line, "")
		if subject = strings.TrimRight(subject, " .:"); subject != "" && len(subject) < 160 && !reVague.MatchString(subject) {
			line = subject + ". " + capital(line)
		}
		return shorten(line)
	}
	return ""
}
