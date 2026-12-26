// What every page shares.
import { useEffect, useState } from "react";
import { LABELS, age, note, quote } from "./releases.js";

// The public demo (`make demo`) is the replay and its company pages, read from one saved file: no server.
export const DEMO = import.meta.env.MODE === "demo";
const SOURCE = "https://github.com/Vartika222/SignalDesk";
export const companyLink = (ticker) => (DEMO ? `?company=${encodeURIComponent(ticker)}` : `/company/${encodeURIComponent(ticker)}`);
const et = (iso, options) => new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", ...options }).format(new Date(iso));
export const clock = (iso) => et(iso, { hour: "2-digit", minute: "2-digit" });
export const dayOf = (iso) => et(iso, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

async function getJSON(url) {
  if (DEMO) {
    if (url === "answers.json") return (await fetch(url)).json();
    const saved = await (await fetch("data.json")).json();
    if (url === "/api/followable") {
      return { companies: Object.entries(saved.companies).map(([ticker, [latest]]) => ({ ticker, name: latest.company })) };
    }
    const releases = url.startsWith("/api/board") ? saved.day : saved.companies[decodeURIComponent(url.split("/").pop())];
    if (!releases) throw new Error("this company is not in the demo");
    return { releases };
  }
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

/** Fetch JSON, again every `every` ms if given. Keeps the last good data when a refresh fails. */
export function useJSON(url, every) {
  const [state, setState] = useState({ data: null, error: null });
  useEffect(() => {
    let stop = false, timer;
    const load = async () => {
      try {
        const data = await getJSON(url);
        if (!stop) setState({ data, error: null });
      } catch (e) {
        if (!stop) setState((s) => ({ ...s, error: e.message }));
      }
      if (every && !stop) timer = setTimeout(load, every);
    };
    load();
    return () => { stop = true; clearTimeout(timer); };
  }, [url, every]);
  return state;
}

export function Page({ overline, title, lede, current, children }) {
  const link = (href, text) => <a href={href} aria-current={current === href ? "page" : undefined}>{text}</a>;
  useEffect(() => { document.title = `${title} · Signal Desk`; }, [title]);
  return (
    <>
      <section className="band"><div className="wrap narrow">
        <header className="topbar">
          <a className="wordmark" href={DEMO ? "./" : "/"}>Signal Desk</a>
          <nav className="pill-nav" aria-label="Pages">
            {DEMO
              ? <>{link("./", "Replay")}{link("?page=alerts", "Alerts")}{link("?page=answers", "Answers")}<a href={SOURCE}>How it’s built</a></>
              : <>{link("/live", "Live")}{link("/replay", "Replay")}{link("/alerts", "Alerts")}{link("/ask", "Ask")}</>}
          </nav>
        </header>
        <section className="intro">
          <p className="overline">{overline}</p>
          <h1 className="h-lg">{title}</h1>
          <p className="lede">{lede}</p>
        </section>
      </div></section>
      <main className="wrap narrow board">{children}</main>
      <div className="wrap narrow"><footer className="site">
        <span>Research only, not investment advice.</span>
        {DEMO && <span>Saved results, not live data</span>}
      </footer></div>
    </>
  );
}

export function Release({ r, when, showCompany = true }) {
  const label = LABELS[r.label];
  return (
    <li className="release fade-up">
      <div className="release-top">
        <time dateTime={r.accepted_at}>{when(r.accepted_at)}</time>
        {showCompany && (r.ticker
          ? <a className="who" href={companyLink(r.ticker)}><b>{r.ticker}</b> {r.company}</a>
          : <span className="who">{r.company}</span>)}
        {label && <span className={`badge ${label.badge}`}>{label.text}</span>}
      </div>
      {r.quote && <blockquote><mark>{quote(r)}</mark></blockquote>}
      <p className="meta">
        {note(r) && <>{note(r)} </>}
        {r.seconds_to_see != null && <>Spotted {age(r.seconds_to_see)} after filing. </>}
        {r.url && <a href={r.url} target="_blank" rel="noreferrer" aria-label={`${r.company} release on SEC.gov`}>Read it on SEC.gov</a>}
      </p>
    </li>
  );
}

export const Problem = ({ error }) => error && <p className="card s-bad" role="alert">Can’t load the board: {error}</p>;
export const Loading = () => <p><span className="spinner" />Loading…</p>;
