package main

import (
	"reflect"
	"testing"
)

func TestParseTickersFile(t *testing.T) {
	tickers, ciks, err := parseTickersFile("aapl\n# comment\nTWTR 1418091  # Twitter\n\nXOM 0000034088\n", []string{"MSFT"})
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"MSFT", "AAPL", "TWTR", "XOM"}; !reflect.DeepEqual(tickers, want) {
		t.Errorf("tickers = %v, want %v", tickers, want)
	}
	if want := map[string]string{"TWTR": "0001418091", "XOM": "0000034088"}; !reflect.DeepEqual(ciks, want) {
		t.Errorf("ciks = %v, want %v", ciks, want)
	}
	for _, bad := range []string{"TWTR abc", "TWTR 0", "TWTR 12345678901", "A B C"} {
		if _, _, err := parseTickersFile(bad, nil); err == nil {
			t.Errorf("%q: want error", bad)
		}
	}
}
