// What every page shares.
import { useEffect, useState } from "react";
import { Blocks, Pixel } from "./pixels.jsx";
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

const NAV = DEMO
  ? { dashboard: "Dashboard", replay: "Replay", alerts: "Alerts", answers: "Answers" }
  : { dashboard: "Dashboard", live: "Live", replay: "Replay", alerts: "Alerts", ask: "Ask" };
/** The app has /alerts, the demo ?page=alerts. Asking needs the local model, so the demo links to saved answers. */
export const pageLink = (name) => (DEMO ? `?page=${name === "ask" ? "answers" : name}` : `/${name}`);

export function TopBar({ current }) {
  return (
    <header className="site-top"><div className="wrap topbar">
      <a className="wordmark" href={DEMO ? "./" : "/"}>Signal Desk</a>
      <nav className="site-nav" aria-label="Pages">
        {Object.entries(NAV).map(([name, text]) => <a key={name} href={pageLink(name)} aria-current={current === pageLink(name) ? "page" : undefined}>{text}</a>)}
      </nav>
    </div></header>
  );
}

export function Footer() {
  return (
    <footer className="site"><div className="wrap">
      <div><p className="big">Signal Desk</p><p>Research only, not investment advice.{DEMO && " Saved results, not live data."}</p></div>
      <Blocks className="foot-blocks" rows={["....oooo", "yyyoo...", "..bbbb.."]} />
      <ul>
        {Object.entries(NAV).map(([name, text]) => <li key={name}><a href={pageLink(name)}>{text}</a></li>)}
        <li><a href={SOURCE}>Source on GitHub</a></li>
      </ul>
    </div></footer>
  );
}

export function Page({ overline, title, lede, current, wide, children }) {
  useEffect(() => { document.title = `${title} · Signal Desk`; }, [title]);
  const wrap = wide ? "wrap" : "wrap narrow";
  return (
    <>
      <TopBar current={current} />
      <main className={`${wrap} board`}>
        <section className="intro">
          {overline && <p className="overline">{overline}</p>}
          <h1 className="h-lg">{title}</h1>
          <p className="lede">{lede}</p>
        </section>
        {children}
      </main>
      <Footer />
    </>
  );
}

export function Label({ r }) {
  const label = LABELS[r.label];
  return label && <span className={`badge ${label.badge}`}><Pixel name={r.label} size={11} />{label.text}</span>;
}

export function Release({ r, when, showCompany = true }) {
  return (
    <li className="release fade-up">
      <div className="release-top">
        <time dateTime={r.accepted_at}>{when(r.accepted_at)}</time>
        {showCompany && (r.ticker
          ? <a className="who" href={companyLink(r.ticker)}><b>{r.ticker}</b> {r.company}</a>
          : <span className="who">{r.company}</span>)}
        <Label r={r} />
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
