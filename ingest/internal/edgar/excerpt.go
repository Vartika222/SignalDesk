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

// Excerpt returns how an 8-K tells its most important subject: the first real sentences under that item, or
// under the next one, shortened. It is empty when none are found.
func Excerpt(doc []byte, items string) string {
	s := reSpace.ReplaceAllString(reScript.ReplaceAllString(string(doc), ""), " ") // line breaks in the source mean nothing
	s = html.UnescapeString(reTag.ReplaceAllString(reBlock.ReplaceAllString(s, "\n"), ""))
	lines, have := strings.Split(s, "\n"), strings.Split(items, ",")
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
		line = reDefined.ReplaceAllString(reLead.ReplaceAllString(line, ""), "")
		if r := []rune(line); len(r) > excerptLen {
			line = string(r[:excerptLen])
			line = strings.TrimRight(line[:strings.LastIndex(line, " ")], " ,;:(") + "…"
		}
		first, n := utf8.DecodeRuneInString(line)
		return string(unicode.ToUpper(first)) + line[n:]
	}
	return ""
}
