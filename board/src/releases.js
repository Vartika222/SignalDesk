// Plain functions the pages share; tested with `npm test`.

export const REPLAY_DAY = "2026-10-29"; // the day `signaldesk board-label` labels by default

export const LABELS = {
  raised: { text: "Raised", badge: "ok" },
  lowered: { text: "Lowered", badge: "down" },
  not_sure: { text: "Not sure", badge: "" },
};

/** Real quotes the landing page shows; the tests check them against the saved day. */
export const EXAMPLES = {
  raised: { ticker: "EME", company: "EMCOR", quote: "Increases 2026 Non-GAAP Diluted EPS Guidance Range to $34.50 - $35.50 from $32.00 - $33.25" },
  lowered: { ticker: "XRX", company: "Xerox", quote: "As a result, we are lowering our full-year adjusted operating income and free cash flow guidance." },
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

/** The dashboard chart: one column per hour or per day, empty ones in between kept, raises at the bottom. */
export function columns(releases, by) {
  if (!releases.length) return [];
  const keyOf = (r) => (by === "hour" ? usHour(r.accepted_at) : Date.parse(usDay(r.accepted_at)) / DAY_MS);
  const keys = releases.map(keyOf), rank = ["raised", "lowered", "not_sure"], out = [];
  for (let key = Math.min(...keys); key <= Math.max(...keys); key++) {
    const items = releases.filter((r, i) => keys[i] === key).sort((a, b) => (rank.indexOf(a.label) + 4) % 4 - (rank.indexOf(b.label) + 4) % 4);
    out.push({ key, items, text: by === "hour" ? `${key}:00` : new Date(key * DAY_MS).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) });
  }
  return out;
}

/** Replay: the first `n` filings of the day as they arrived, newest on top. `releases` is newest first. */
export const arrived = (releases, n) => releases.slice(releases.length - n);

/** The alerts page: every release of the companies you follow, or every raise and cut if you follow none. */
export const alertsFor = (releases, follows) => releases.filter((r) =>
  r.label && (follows.length ? follows.includes(r.ticker) : r.label !== "not_sure"));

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
