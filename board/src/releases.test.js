import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { EXAMPLES, age, arrived, byCompany, columns, command, counts, dayText, expected, findTicker, fresh, merge, note, quote, recent, weekOf, weeks } from "./releases.js";

const day = [{ id: "c", label: "raised" }, { id: "b", label: null }, { id: "a", label: "not_sure" }]; // newest first

test("replay adds filings oldest first and keeps the newest on top", () => {
  assert.deepEqual(arrived(day, 0), []);
  assert.deepEqual(arrived(day, 2).map((r) => r.id), ["b", "a"]);
  assert.deepEqual(arrived(day, 3), day);
});

test("an unread release is counted in the total only", () => {
  assert.deepEqual(counts(day), { all: 3, raised: 1, lowered: 0, not_sure: 1 });
});

test("notes: a clear call needs none, everything else says why", () => {
  assert.equal(note({ status: "done", label: "raised", check: "exact" }), "");
  assert.equal(note({ status: "done", label: "not_sure", check: "unclear_wording" }), "");
  assert.match(note({ status: "queued", label: null }), /Downloading/);
  assert.match(note({ status: "done", label: null }), /Not read/);
  assert.match(note({ status: "done", label: "not_sure", check: "model_disagrees" }), /disagreed/);
});

test("quotes lose the bullet in front and nothing else", () => {
  assert.equal(quote({ quote: "◾ | Raised outlook | $8.30" }), "Raised outlook | $8.30");
  assert.equal(quote({ quote: "$8.30, up from $8.10" }), "$8.30, up from $8.10");
  assert.equal(quote({ quote: null }), undefined);
});

test("ages", () => {
  assert.equal(age(-1), "0 s");
  assert.equal(age(8.4), "8 s");
  assert.equal(age(7200), "2 h");
  assert.equal(age(172800), "2 days");
});

const board = [
  { id: "3", ticker: "NKE", label: null }, { id: "2", ticker: "XRX", label: "lowered" }, { id: "1", ticker: "NKE", label: "not_sure" },
];

test("each release is news once, only for followers, and not when alerts are first turned on", () => {
  const first = fresh(board, ["NKE"], null);
  assert.deepEqual(first.news, []);
  const labelled = [{ id: "3", ticker: "NKE", label: "raised" }, ...board.slice(1)];
  const second = fresh(labelled, ["NKE"], first.seen);
  assert.deepEqual(second.news.map((r) => r.id), ["3"]);
  assert.deepEqual(fresh(labelled, ["NKE"], second.seen).news, []);
  assert.deepEqual(fresh(labelled, ["NKE", "XRX"], second.seen).news, [], "following later does not replay old filings");
  assert.deepEqual(fresh(labelled, [], first.seen).news, []);
});

test("companies are found by ticker or by a name only one of them has", () => {
  const list = [{ ticker: "XRX", name: "XEROX CORP" }, { ticker: "MO", name: "ALTRIA GROUP" }, { ticker: "KIM", name: "KIMCO GROUP" }];
  assert.equal(findTicker(list, "xrx"), "XRX");
  assert.equal(findTicker(list, "Xerox"), "XRX");
  assert.equal(findTicker(list, "MO · ALTRIA GROUP"), "MO");
  assert.equal(findTicker(list, "group"), undefined);
  assert.equal(findTicker(list, " "), undefined);
});

test("the landing page's examples are in the saved day, with that label", () => {
  const { releases: saved } = JSON.parse(readFileSync(new URL("../demo/day.json", import.meta.url)));
  for (const [label, e] of Object.entries(EXAMPLES)) {
    const r = saved.find((x) => x.url === e.url);
    assert.equal(r.label, label);
    assert.equal(quote(r), e.quote);
  }
  assert.deepEqual(counts(saved), { all: 69, raised: 19, lowered: 1, not_sure: 49 }); // the page says 69, 20 and 49
});

test("chart columns use US time, keep empty ones, and put raises first", () => {
  const at = (id, accepted_at, label) => ({ id, accepted_at, label });
  const list = [at("late", "2026-10-29T22:10:00Z", "raised"), at("ns", "2026-10-29T20:05:00Z", "not_sure"), at("up", "2026-10-29T20:55:00Z", "raised"), at("new", "2026-10-29T20:01:00Z", null)];
  assert.deepEqual(columns(list).map((c) => [c.text, c.items.map((r) => r.id)]), [["16:00", ["up", "ns", "new"]], ["17:00", []], ["18:00", ["late"]]]);
  assert.deepEqual(columns([]), []);
});

test("recent keeps 14 US days", () => {
  const list = ["2026-12-28T15:00:00Z", "2026-12-15T15:00:00Z", "2026-12-14T15:00:00Z"].map((accepted_at) => ({ accepted_at }));
  assert.equal(recent(list, Date.parse("2026-12-28T16:00:00Z")).length, 2);
});

test("what is live now sits on top of the history, once", () => {
  const live = [{ id: "b", label: "raised", accepted_at: "2026-12-17T10:00:00Z" }];
  const tape = [{ id: "c", accepted_at: "2026-12-18T10:00:00Z" }, { id: "b", label: null, accepted_at: "2026-12-17T10:00:00Z" }, { id: "a", accepted_at: "2026-12-01T10:00:00Z" }];
  const all = merge(live, tape);
  assert.deepEqual(all.map((r) => r.id), ["c", "b", "a"]);
  assert.equal(all[1].label, "raised");
});

test("weeks start on Monday in New York and quiet weeks stay", () => {
  // 02:00 UTC on Monday is still Sunday evening in New York, so the week before
  const list = ["2026-10-26T02:00:00Z", "2026-10-26T15:00:00Z", "2026-11-13T15:00:00Z"].map((accepted_at) => ({ accepted_at, label: "raised" }));
  assert.equal(dayText(weekOf(list[1].accepted_at), { weekday: "short" }), "Mon 26 Oct");
  assert.deepEqual(weeks(list).map((w) => [dayText(w.week), w.raised]), [["19 Oct", 1], ["26 Oct", 1], ["2 Nov", 0], ["9 Nov", 1]]);
});

test("the next report is expected 52 weeks after last year's", () => {
  const r = (ticker, day) => ({ ticker, company: ticker, accepted_at: `${day}T21:00:00Z` });
  const now = Date.parse("2026-12-28T15:00:00Z");
  const list = [r("JPM", "2026-10-14"), r("JPM", "2026-04-14"), r("JPM", "2026-01-14"), r("EARLY", "2026-12-22"), r("EARLY", "2026-01-05"), r("NEW", "2026-12-01")];
  assert.deepEqual(expected(byCompany(list), now).map((e) => [e.ticker, dayText(e.day, { weekday: "short" })]),
    [["JPM", "Wed 13 Jan"], ["NEW", "Tue 30 Nov"], ["EARLY", "Tue 21 Dec"]]);
});

test("the command line takes filters, tickers and names", () => {
  const list = [{ ticker: "ALL", name: "Allstate" }, { ticker: "XRX", name: "Xerox" }];
  assert.deepEqual(command(list, " Raised "), { filter: "raised" });
  assert.deepEqual(command(list, "all"), { ticker: "ALL" });
  assert.deepEqual(command(list, "xerox"), { ticker: "XRX" });
  assert.equal(command(list, "buy"), null);
});
