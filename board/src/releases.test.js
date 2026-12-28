import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { NOTABLE, trades, EXAMPLES, age, arrived, away, byCompany, columns, command, counts, dayText, detail, expected, feed, findTicker, fresh, headline, merge, note, quote, recent, visit, weekOf, weeks, weight } from "./releases.js";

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

const T = Date.parse("2026-12-28T15:00:00Z"), ago = (h) => new Date(T - h * 3_600_000).toISOString();
const sale = { id: "s", ticker: "MU", action: "sell", value: 2_145_678, shares: 10, role: "CEO", planned: false, accepted_at: ago(2) };
const ceo = { id: "n", ticker: "NKE", items: "5.02,8.01,9.01", accepted_at: ago(3) };

test("events read in plain words, the most important subject first", () => {
  assert.equal(headline(sale), "Insider sold $2.15M");
  assert.equal(detail({ ...sale, planned: true }), "CEO, planned in advance");
  assert.equal(headline(ceo), "Director or executive change");
  assert.equal(detail(ceo), "Other announcement");
  assert.equal(detail({ ...ceo, excerpt: "She will leave." }), "She will leave.");
  assert.equal(headline({ items: "9.99", id: "x" }), "Other announcement", "an item the SEC adds later");
  assert.equal(headline({ label: null, status: "done" }), "Being read");
});

test("a planned or small trade matters less than an unplanned one, and a buy more than a sale", () => {
  assert.ok(weight({ ...sale, action: "buy" }) > weight(sale) && weight(sale) > weight({ ...sale, planned: true }) && weight(sale) > weight({ ...sale, value: 5000 }));
  assert.ok(weight({ ...ceo, excerpt: "The Chief Financial Officer will leave." }) > weight(ceo));
});

test("one filing is one row, even when it is both a report and an announcement", () => {
  const rows = feed([{ id: "n", ticker: "NKE", label: "raised", quote: null, accepted_at: ago(3) }], [sale, ceo]);
  assert.deepEqual(rows.map((r) => r.id), ["s", "n"]);
  assert.equal(headline(rows[1]), "Raised");
  assert.match(detail(rows[1]), /^Also: Director or executive change/);
});

test("while you were away: the watchlist only, one line per company, routine filings only counted", () => {
  const rows = [sale, ceo, { ...ceo, id: "v", items: "5.07", accepted_at: ago(1) }, { ...ceo, id: "old", accepted_at: ago(50) }];
  const mine = away(rows, ["NKE"], T - 24 * 3_600_000);
  assert.deepEqual([mine.top.map((r) => r.id), mine.rest], [["n"], 1]);
  assert.deepEqual(away(rows, [], T - 24 * 3_600_000).top.map((r) => r.id), ["n", "s"], "no watchlist: everyone, biggest first");
  assert.deepEqual(away(rows, ["XRX"], 0), { top: [], rest: 0 });
});

test("a visit starts where the last one ended; a reload does not start a new one", () => {
  const first = visit(null, T), reload = visit(first, T + 60_000), back = visit(reload, T + 10 * 3_600_000);
  assert.equal(first.from, T - 7 * 86_400_000);
  assert.equal(reload.from, first.from);
  assert.equal(back.from, T + 60_000);
});

test("a pasted list of holdings becomes a watchlist", () => {
  const list = [{ ticker: "AAPL", name: "Apple" }, { ticker: "BRK.B", name: "Berkshire" }, { ticker: "MU", name: "Micron" }];
  assert.deepEqual(command(list, "watch aapl, BRK.B\nMU aapl TCS"), { watch: ["AAPL", "BRK.B", "MU"], unknown: ["TCS"] });
  assert.deepEqual(command(list, "watchlist"), { filter: "watch" });
});

test("trades that one company's insiders filed on one day are one row", () => {
  const cfo = { ...sale, id: "s2", who: "Rao", role: "CHIEF FINANCIAL OFFICER", value: 1e6, accepted_at: ago(3) }, first = { ...sale, who: "Doe" };
  const other = [{ ...cfo, id: "buy", action: "buy" }, { ...cfo, id: "plan", planned: true }, { ...cfo, id: "before", accepted_at: ago(30) }, { ...cfo, id: "nke", ticker: "NKE" }];
  const rows = feed([], [first, cfo, ...other]);
  assert.deepEqual(rows.map((r) => r.id).sort(), ["before", "buy", "nke", "plan", "s"]);
  const row = rows.find((r) => r.id === "s");
  assert.equal(headline(row), "2 insiders sold $3.15M");
  assert.equal(detail(row), "CEO, Chief Financial Officer");
  assert.deepEqual(trades(row).map((t) => [t.id, t.value]), [["s", 2_145_678], ["s2", 1e6]]);
  assert.equal(first.value, 2_145_678, "the original is left alone");
});

test("a letter from abroad is named by its words", () => {
  const is = (excerpt) => headline({ items: "6-K", excerpt });
  assert.equal(is("The RBI has approved appointment of Mr. Bagchi as the Managing Director & Chief Executive Officer"), "Top job changes hands");
  assert.equal(is("The United States Food and Drug Administration (USFDA) completed a Pre-Approval Inspection"), "Drug approval or inspection");
  assert.equal(is("Intimation of Earnings call. Acme will announce results for the quarter ended"), "Investor calendar");
  assert.equal(is(undefined), "Announcement");
  assert.ok(weight({ items: "6-K", excerpt: "allotted 7,050 equity shares" }) < NOTABLE);
});
