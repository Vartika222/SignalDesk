// Plain functions the pages share; tested with `npm test`.

export const REPLAY_DAY = "2026-10-29"; // the day `signaldesk board-label` labels by default

export const LABELS = {
  raised: { text: "Raised", badge: "up" },
  lowered: { text: "Lowered", badge: "down" },
  not_sure: { text: "Not sure", badge: "" },
};

/** Real quotes the landing page shows; the tests check them against the saved day. */
export const EXAMPLES = {
  raised: { url: "https://www.sec.gov/Archives/edgar/data/105634/000010563426000132/eme-ex991_2026930xq3.htm", company: "EMCOR", quote: "Increases 2026 Non-GAAP Diluted EPS Guidance Range to $34.50 - $35.50 from $32.00 - $33.25" },
  lowered: { url: "https://www.sec.gov/Archives/edgar/data/108772/000177045026000044/ex991xrx930268-ker.htm", company: "Xerox", quote: "As a result, we are lowering our full-year adjusted operating income and free cash flow guidance." },
};

/** What a row says besides its label. The usual reason for "not sure" is explained once, above the list. */
export function note(r) {
  if (r.status === "failed") return "Couldn’t download this release from the SEC.";
  if (r.status === "queued") return "Just filed. Downloading…";
  if (!r.label) return "Not read yet. The AI model is reading it, or waiting for its turn.";
  if (r.check === "model_disagrees") return "The wording rules and the AI model disagreed, so it makes no call.";
  return "";
}

/** The quote without the bullet or table mark in front of it. */
export const quote = (r) => r.quote?.replace(/^[^\p{L}\p{N}$"“(]+/u, "");

export function counts(releases) {
  const n = { all: releases.length, raised: 0, lowered: 0, not_sure: 0 };
  for (const r of releases) if (r.label in n) n[r.label]++;
  return n;
}

const usDay = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(t));
const usHour = (t) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit" }).format(new Date(t)));
const DAYS = 14, DAY_MS = 86_400_000;

/** The releases of the last 14 US days, today included. */
export const recent = (releases, now) => releases.filter((r) => usDay(r.accepted_at) > usDay(now - DAYS * DAY_MS));

/** One column per hour of a day, empty ones in between kept, raises at the bottom. */
export function columns(releases) {
  if (!releases.length) return [];
  const keys = releases.map((r) => usHour(r.accepted_at)), rank = ["raised", "lowered", "not_sure"], out = [];
  for (let key = Math.min(...keys); key <= Math.max(...keys); key++) {
    const items = releases.filter((r, i) => keys[i] === key).sort((a, b) => (rank.indexOf(a.label) + 4) % 4 - (rank.indexOf(b.label) + 4) % 4);
    out.push({ key, items, text: `${key}:00` });
  }
  return out;
}

/** What the watcher sees now, on top of the labelled history. Both are newest first. */
export function merge(live, tape) {
  const ids = new Set(live.map((r) => r.id));
  return [...live, ...tape.filter((r) => !ids.has(r.id))].sort((a, b) => Date.parse(b.accepted_at) - Date.parse(a.accepted_at));
}

/** 8-K item number -> what it means, and how much it matters (for picking what to show someone who was away). */
const ITEMS = {
  "1.03": ["Bankruptcy", 95], "4.02": ["Past accounts unreliable", 95], "5.01": ["Company changed hands", 85], "1.05": ["Cybersecurity incident", 80],
  "2.01": ["Closed a big purchase or sale", 70], "2.04": ["Debt called in early", 70], "2.06": ["Wrote down assets", 65], "4.01": ["Changed auditor", 65], "2.05": ["Closures or job cuts", 65],
  "5.02": ["Director or executive change", 60], "3.01": ["Stock listing change", 55], "1.01": ["Signed a major agreement", 50], "1.02": ["Ended a major agreement", 50],
  "2.03": ["Took on debt", 30], "3.02": ["Sold shares privately", 30], "3.03": ["Shareholder rights change", 25], "5.03": ["Changed its bylaws", 15], "5.07": ["Shareholder vote", 15],
  "7.01": ["Investor update", 10], "8.01": ["Other announcement", 10],
};
/** A foreign company's 6-K has no item numbers, only a letter: its words decide, the first that fit. */
const ABROAD = "6-K";
const TOPICS = [
  [/earnings call|conference call|investor conference|investor presentation|recordings?\b|transcript|meeting of the board .*(scheduled|will be) (to be )?held|board meeting for approval|trading window|postal ballot|e-voting|will announce results/i, "Investor calendar", 10],
  [/(financial )?results (of operations )?for the (quarter|half|nine|year)|Q\d revenue|quarter ended .*results/i, "Reported results", 60],
  [/(chief executive|chief financial|managing director|\bCEO\b|\bCFO\b).*(appoint|resign|superannuat|vacated|step)|(appoint|resign|superannuat|vacated|step).*(chief executive|chief financial|managing director|\bCEO\b|\bCFO\b)/i, "Top job changes hands", 75],
  [/appoint|resign|superannuat|senior management/i, "Director or executive change", 45],
  [/USFDA|food (and|&) drug|biosimilar|out of specification|drugs control/i, "Drug approval or inspection", 60],
  [/\bfire\b|accident|cyber|breach/i, "Incident", 60],
  [/tax|GST|penalt|show cause|demand amounting/i, "Tax or legal order", 30],
  [/acqui|divest|merger|amalgamat|stake/i, "Bought or sold a business", 60],
  [/ratings?\b/i, "Credit rating", 20],
  [/\bnotes\b|bonds|debenture/i, "Took on debt", 25],
  [/stock option|allotted|equity shares/i, "Issued staff shares", 5],
  [/advances|deposits/i, "Business update", 45],
];
const topic = (r) => TOPICS.find(([words]) => words.test(r.excerpt)) ?? [null, "Announcement", 15];
export const isAbroad = (r) => r.items === ABROAD;
const items = (r) => (r.items ?? "").split(",").filter((i) => ITEMS[i]).sort((a, b) => ITEMS[b][1] - ITEMS[a][1]);
const dollars = (n) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumSignificantDigits: 3 }).format(n);

export const isTrade = (r) => Boolean(r.action);
/** One company's insiders often file within minutes of each other: each trade in such a row. */
export const trades = (r) => r.trades ?? [r];
const people = (r) => new Set(trades(r).map((t) => t.who)).size;
/** "CHIEF ACCOUNTING OFFICER" the way people write it. Short words stay: SVP, CFO. */
export const role = (r) => (/[a-z]/.test(r.role) ? r.role : r.role.replace(/[A-Z]{4,}/g, (w) => w[0] + w.slice(1).toLowerCase()).replace(/\b(AND|OF|THE|FOR)\b/g, (w) => w.toLowerCase()));
export const isNews = (r) => r.items != null && !("label" in r);

/** What happened, in a few words. */
export function headline(r) {
  if (isTrade(r)) return `${people(r) > 1 ? `${people(r)} insiders` : "Insider"} ${r.action === "buy" ? "bought" : "sold"} ${dollars(r.value)}`;
  if (isAbroad(r)) return topic(r)[1];
  if (isNews(r)) return items(r).length ? ITEMS[items(r)[0]][0] : "Other announcement";
  return LABELS[r.label]?.text ?? (r.status === "queued" ? "Just filed" : "Being read");
}

/** The other subjects of an announcement. */
export const others = (r) => items(r).slice(1).map((i) => ITEMS[i][0]).join(", ").toLowerCase();

/** The rest of it: the company's own words, the other subjects of the filing, or who traded. */
export function detail(r) {
  if (isTrade(r)) return `${[...new Set(trades(r).map(role))].join(", ")}${r.planned ? ", planned in advance" : ""}`;
  const also = items(r).slice(isNews(r) ? 1 : 0).map((i) => ITEMS[i][0]);
  return isNews(r) ? r.excerpt ?? also.join(" · ") : quote(r) ?? (also.length ? `Also: ${also.join(" · ")}` : "");
}

export const NOTABLE = 40;
/** How much a row matters, 0 to 100. A trade planned months ahead, or a small one, says little. */
export function weight(r) {
  if (isTrade(r)) return r.planned ? 5 : r.action === "buy" ? (r.value >= 1e5 ? 75 : 20) : r.value >= 1e7 ? 62 : r.value >= 1e6 ? 45 : 10;
  if (isAbroad(r)) return topic(r)[2];
  const top = /Chief (Executive|Financial) Officer/.test(r.excerpt) && r.items.includes("5.02") ? 75 : 0; // not just a new board member
  if (isNews(r)) return Math.max(top, ...items(r).map((i) => ITEMS[i][1]));
  return { lowered: 100, raised: 90, not_sure: 40 }[r.label] ?? 0;
}

/** Everything filed, newest first. An earnings release and an announcement can be one filing: that is one row.
 *  So are the trades that one company's insiders filed on one day, as long as all bought or all sold. */
export function feed(releases, events) {
  const also = new Map(events.map((e) => [e.id, e.items])), ids = new Set(releases.map((r) => r.id));
  const out = [], groups = new Map();
  for (const r of merge(releases.map((r) => (also.has(r.id) ? { ...r, items: also.get(r.id) } : r)), events.filter((e) => !ids.has(e.id)))) {
    const key = isTrade(r) && r.ticker && [r.ticker, usDay(r.accepted_at), r.action, r.planned].join();
    const first = key && groups.get(key);
    if (!first) { const row = key ? { ...r } : r; out.push(row); if (key) groups.set(key, row); }
    else { first.trades = [...trades(first).map((t) => (t === first ? { ...first } : t)), r]; first.value += r.value; first.shares += r.shares; }
  }
  return out;
}

/** Since when to say what was missed. A reload within half an hour is still the same visit. */
export function visit(last, now) {
  if (!last) return { from: now - 7 * DAY_MS, seen: now };
  return { from: now - last.seen > 1_800_000 ? last.seen : last.from, seen: now };
}

/** What mattered since then, one line per company and five at most. Without a watchlist: across the S&P 500. */
export function away(rows, follows, from) {
  const missed = rows.filter((r) => Date.parse(r.accepted_at) > from && (!follows.length || follows.includes(r.ticker)));
  const top = [...byCompany(missed).values()].map((list) => list.reduce((a, b) => (weight(b) > weight(a) ? b : a)))
    .filter((r) => weight(r) >= NOTABLE).sort((a, b) => weight(b) - weight(a) || Date.parse(b.accepted_at) - Date.parse(a.accepted_at)).slice(0, 5);
  return { top, rest: missed.length - top.length };
}

/** Ticker -> that company's releases, newest first. */
export function byCompany(releases) {
  const out = new Map();
  for (const r of releases) if (r.ticker) out.has(r.ticker) ? out.get(r.ticker).push(r) : out.set(r.ticker, [r]);
  return out;
}

const dayNumber = (t) => Date.parse(usDay(t)) / DAY_MS;
export const dayText = (n, more) => new Date(n * DAY_MS).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC", ...more });
/** Monday of a release's US week, as a day number. */
export const weekOf = (t) => { const n = dayNumber(t); return n - ((n + 3) % 7); }; // day 0 was a Thursday

/** Counts per week, quiet weeks kept. */
export function weeks(releases) {
  if (!releases.length) return [];
  const keys = releases.map((r) => weekOf(r.accepted_at)), out = new Map();
  for (let w = Math.min(...keys); w <= Math.max(...keys); w += 7) out.set(w, { week: w, all: 0, raised: 0, lowered: 0, not_sure: 0 });
  releases.forEach((r, i) => { const w = out.get(keys[i]); w.all++; if (r.label) w[r.label]++; });
  return [...out.values()];
}

/** When each company probably reports next: 52 weeks after the same report last year, soonest first.
 *  Left out if it has reported in the three weeks before, because then it was early. */
export function expected(companies, now) {
  const today = dayNumber(now), out = [];
  for (const [ticker, list] of companies) {
    const days = list.map((r) => dayNumber(r.accepted_at));
    const next = days.map((d) => d + 364).filter((d) => d >= today && !days.some((x) => x > d - 21 && x <= d)).sort((a, b) => a - b)[0];
    if (next) out.push({ ticker, company: list[0].company, last: list[0], day: next });
  }
  return out.sort((a, b) => a.day - b.day || a.ticker.localeCompare(b.ticker));
}

export const COMMANDS = { everything: "all", raised: "raised", lowered: "lowered", unsure: "not_sure", news: "news", insiders: "trades", india: "abroad", watchlist: "watch" };
/** What was typed into the command line: a filter, a company, "watch AAPL, MSFT …", or nothing we know. */
export function command(companies, text) {
  const list = text.trim().match(/^watch\s+(.+)$/is);
  if (list) {
    const known = new Set(companies.map((c) => c.ticker)), words = [...new Set(list[1].toUpperCase().split(/[^A-Z0-9.\-]+/).filter(Boolean))];
    return { watch: words.filter((w) => known.has(w)), unknown: words.filter((w) => !known.has(w)) };
  }
  const filter = COMMANDS[text.trim().toLowerCase()];
  if (filter) return { filter };
  const ticker = findTicker(companies, text);
  return ticker ? { ticker } : null;
}

/** Replay: the first `n` filings of the day as they arrived, newest on top. `releases` is newest first. */
export const arrived = (releases, n) => releases.slice(releases.length - n);

/** What to notify about now. `seen` is the ids handled before, or null the first time: then nothing is news. */
export function fresh(releases, follows, seen) {
  const labelled = releases.filter((r) => r.label || weight(r) >= NOTABLE);
  return {
    news: seen ? labelled.filter((r) => !seen.includes(r.id) && follows.includes(r.ticker)) : [],
    seen: [...new Set([...labelled.map((r) => r.id), ...(seen ?? [])])].slice(0, 5000), // two busy weeks
  };
}

/** "Xerox", "xrx" or "XRX · XEROX CORP" to its ticker, or undefined unless exactly one company fits. */
export function findTicker(companies, text) {
  const t = text.split(" · ")[0].trim().toLowerCase();
  if (!t) return undefined;
  const exact = companies.find((c) => c.ticker.toLowerCase() === t);
  if (exact) return exact.ticker;
  const named = companies.filter((c) => c.name.toLowerCase().includes(t));
  return named.length === 1 ? named[0].ticker : undefined;
}

/** "8 s", "3 min", "5 h", "2 days" */
export function age(seconds) {
  if (seconds < 90) return `${Math.max(0, Math.round(seconds))} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 129600) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86400)} days`;
}
