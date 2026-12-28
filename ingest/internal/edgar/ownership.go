package edgar

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// Trade is what one Form 4 says an insider bought, or sold, on the open market, added up.
type Trade struct {
	Action        string // buy or sell
	Who, Role     string
	Shares, Value float64
	Planned       bool // under a trading plan set up earlier (Rule 10b5-1)
}

// SubmissionURL is the whole filing as one text file.
func (f Filing) SubmissionURL() string {
	return fmt.Sprintf("https://www.sec.gov/Archives/edgar/data/%s/%s/%s.txt", f.CIKInt(), f.AccessionNoDashes(), f.AccessionNumber)
}

// ParseForm4 reads the company's CIK and the open-market trades from a Form 4 submission. Most have none:
// they report grants, gifts, tax withholding or option exercises.
func ParseForm4(submission []byte) (issuerCIK string, trades []Trade, err error) {
	_, body, ok := bytes.Cut(submission, []byte("<XML>"))
	body, _, end := bytes.Cut(body, []byte("</XML>"))
	if !ok || !end {
		return "", nil, errors.New("form 4: no XML in it")
	}
	var doc struct {
		XMLName xml.Name `xml:"ownershipDocument"`
		Issuer  string   `xml:"issuer>issuerCik"`
		Owners  []struct {
			Name     string `xml:"reportingOwnerId>rptOwnerName"`
			Director string `xml:"reportingOwnerRelationship>isDirector"`
			Officer  string `xml:"reportingOwnerRelationship>isOfficer"`
			Large    string `xml:"reportingOwnerRelationship>isTenPercentOwner"`
			Title    string `xml:"reportingOwnerRelationship>officerTitle"`
		} `xml:"reportingOwner"`
		Planned string `xml:"aff10b5One"`
		Trades  []struct {
			Code   string `xml:"transactionCoding>transactionCode"`
			Shares string `xml:"transactionAmounts>transactionShares>value"`
			Price  string `xml:"transactionAmounts>transactionPricePerShare>value"`
		} `xml:"nonDerivativeTable>nonDerivativeTransaction"`
	}
	if err := xml.Unmarshal(bytes.TrimSpace(body), &doc); err != nil {
		return "", nil, fmt.Errorf("form 4: %w", err)
	}
	if doc.Issuer == "" || len(doc.Owners) == 0 {
		return "", nil, errors.New("form 4: no company or no owner")
	}
	yes := func(s string) bool { s = strings.TrimSpace(s); return s == "1" || strings.EqualFold(s, "true") }
	o := doc.Owners[0] // several owners on one form report the same trade together
	role := "Insider"
	switch title := strings.TrimSpace(o.Title); {
	case yes(o.Officer) && title != "" && !strings.Contains(strings.ToLower(title), "remark"):
		role = title
	case yes(o.Officer):
		role = "Officer"
	case yes(o.Director):
		role = "Director"
	case yes(o.Large):
		role = "10% owner"
	}
	for _, kind := range []struct{ code, action string }{{"P", "buy"}, {"S", "sell"}} {
		t := Trade{Action: kind.action, Who: strings.TrimSpace(o.Name), Role: role, Planned: yes(doc.Planned)}
		for _, x := range doc.Trades {
			if strings.TrimSpace(x.Code) != kind.code {
				continue
			}
			shares, err1 := strconv.ParseFloat(strings.TrimSpace(x.Shares), 64)
			price, err2 := strconv.ParseFloat(strings.TrimSpace(x.Price), 64)
			if err1 != nil || err2 != nil {
				continue // the price is sometimes only in a footnote
			}
			t.Shares += shares
			t.Value += shares * price
		}
		if t.Value > 0 {
			trades = append(trades, t)
		}
	}
	return fmt.Sprintf("%010s", strings.TrimSpace(doc.Issuer)), trades, nil
}
