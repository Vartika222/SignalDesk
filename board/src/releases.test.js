import assert from "node:assert/strict";
import { test } from "node:test";
import { age, alertsFor, arrived, counts, findTicker, fresh, note, quote } from "./releases.js";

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

test("alerts: following nobody shows raises and cuts; following shows everything those companies filed", () => {
  assert.deepEqual(alertsFor(board, []).map((r) => r.id), ["2"]);
  assert.deepEqual(alertsFor(board, ["NKE"]).map((r) => r.id), ["1"]);
});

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
