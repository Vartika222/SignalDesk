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
  if (!r.label) return "Not read yet.";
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

export const COMMANDS = { everything: "all", raised: "raised", lowered: "lowered", unsure: "not_sure", watchlist: "watch" };
/** What was typed into the command line: a filter, a company, or nothing we know. */
export function command(companies, text) {
  const filter = COMMANDS[text.trim().toLowerCase()];
  if (filter) return { filter };
  const ticker = findTicker(companies, text);
  return ticker ? { ticker } : null;
}

/** Replay: the first `n` filings of the day as they arrived, newest on top. `releases` is newest first. */
export const arrived = (releases, n) => releases.slice(releases.length - n);

/** What to notify about now. `seen` is the ids handled before, or null the first time: then nothing is news. */
export function fresh(releases, follows, seen) {
  const labelled = releases.filter((r) => r.label);
  return {
    news: seen ? labelled.filter((r) => !seen.includes(r.id) && follows.includes(r.ticker)) : [],
    seen: [...new Set([...labelled.map((r) => r.id), ...(seen ?? [])])].slice(0, 500), // the board holds 200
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
