package edgar

import (
	"fmt"
	"testing"
)

func form4(owner, planned, trades string) []byte {
	return fmt.Appendf(nil, `<SEC-DOCUMENT><XML>
<?xml version="1.0"?><ownershipDocument><issuer><issuerCik>0000723125</issuerCik></issuer>
<reportingOwner><reportingOwnerId><rptOwnerName>Wright MaryAnn</rptOwnerName></reportingOwnerId>
<reportingOwnerRelationship>%s</reportingOwnerRelationship></reportingOwner>
<aff10b5One>%s</aff10b5One><nonDerivativeTable>%s</nonDerivativeTable></ownershipDocument>
</XML></SEC-DOCUMENT>`, owner, planned, trades)
}

func trade(code, shares, price string) string {
	return fmt.Sprintf(`<nonDerivativeTransaction><transactionCoding><transactionCode>%s</transactionCode></transactionCoding>
<transactionAmounts><transactionShares><value>%s</value></transactionShares><transactionPricePerShare>%s</transactionPricePerShare>
</transactionAmounts></nonDerivativeTransaction>`, code, shares, price)
}

func TestParseForm4(t *testing.T) {
	cik, got, err := ParseForm4(form4(`<isDirector>true</isDirector><officerTitle></officerTitle>`, "false",
		trade("S", "2000.00", "<value>798.96</value>")+trade("S", "1500", "<value>776.51</value>")+
			trade("F", "900", "<value>800</value>")+trade("S", "10", `<footnoteId id="F1"/>`)))
	if err != nil || cik != "0000723125" || len(got) != 1 {
		t.Fatalf("%s %+v %v", cik, got, err)
	}
	if x := got[0]; x.Action != "sell" || x.Role != "Director" || x.Shares != 3500 || x.Value != 2000*798.96+1500*776.51 || x.Planned {
		t.Errorf("%+v", x)
	}
	_, got, err = ParseForm4(form4(`<isDirector>1</isDirector><isOfficer>1</isOfficer><officerTitle>CEO</officerTitle>`, "1",
		trade("P", "10", "<value>5</value>")+trade("S", "10", "<value>6</value>")))
	if err != nil || len(got) != 2 || got[0].Action != "buy" || got[0].Role != "CEO" || !got[1].Planned {
		t.Errorf("%+v %v", got, err)
	}
	if _, got, err = ParseForm4(form4("", "", trade("A", "10", "<value>0</value>"))); err != nil || len(got) != 0 {
		t.Errorf("a grant is not a trade: %+v %v", got, err)
	}
	if _, _, err = ParseForm4([]byte("<html>Request Rate Threshold Exceeded</html>")); err == nil {
		t.Error("an error page was read as a form")
	}
}
