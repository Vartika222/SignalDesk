// What every page shares.
import { SUPABASE, accountsOn } from "./account.config.js";
import { useEffect, useMemo, useState } from "react";
import { Blocks, Pixel } from "./pixels.jsx";
import { LABELS, REPLAY_DAY, merge } from "./releases.js";

// The public site (`make demo`) has no server: it reads the tape from a file that a GitHub job keeps fresh.
export const DEMO = import.meta.env.MODE === "demo";
const SOURCE = "https://github.com/Vartika222/SignalDesk";
export const companyLink = (ticker) => (DEMO ? `?page=terminal&t=${encodeURIComponent(ticker)}` : `/terminal?t=${encodeURIComponent(ticker)}`);
const et = (iso, options) => new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", ...options }).format(new Date(iso));
export const clock = (iso) => et(iso, { hour: "2-digit", minute: "2-digit" });
export const dayOf = (iso) => et(iso, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

const FILES = { "/api/tape": "tape.json", "/api/day": "day.json" };
async function getJSON(url) {
  const res = await fetch(DEMO ? FILES[url] ?? url : url === "/api/day" ? `/api/board?day=${REPLAY_DAY}` : url, { cache: "no-cache" });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

/** Fetch JSON, again every `every` ms if given. Keeps the last good data when a refresh fails. */
export function useJSON(url, every) {
  const [state, setState] = useState({ data: null, error: null });
  useEffect(() => {
    if (!url) return;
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

/** Every labelled release of the year and the recent events, newest on top, and when the SEC was last checked. */
export function useTape() {
  const tape = useJSON("/api/tape", 300_000), live = useJSON(DEMO ? null : "/api/board", 10_000);
  const data = useMemo(() => {
    if (!tape.data || (!DEMO && !live.data)) return null;
    if (DEMO) return { events: [], ...tape.data };
    const ago = live.data.seconds_since_check;
    return { releases: merge(live.data.releases, tape.data.releases), events: merge(live.data.events, tape.data.events), updated: ago == null ? null : new Date(Date.now() - ago * 1000).toISOString() };
  }, [tape.data, live.data]);
  return { data, error: tape.error ?? live.error };
}

/** No link to accounts while they are switched off. */
export const ACCOUNT = accountsOn(SUPABASE) ? { account: "Account" } : {};
const NAV = DEMO
  ? { terminal: "Terminal", answers: "Answers", ...ACCOUNT }
  : { terminal: "Terminal", ask: "Ask", ...ACCOUNT };
/** The app has /terminal, the demo ?page=terminal. Asking needs the local model, so the demo links to saved answers. */
export const pageLink = (name) => (DEMO ? `?page=${name === "ask" ? "answers" : name}` : `/${name}`);

export const ABOUT = DEMO ? "./" : "/";

/** The script in index.html listens for the click and remembers the choice. */
export const ThemeSwitch = () => <button className="theme" type="button" aria-label="Switch between light and dark" />;

export function TopBar({ current }) {
  return (
    <header className="site-top"><div className="topbar">
      <a className="wordmark" href={pageLink("terminal")}>Signal Desk</a>
      <nav className="site-nav" aria-label="Pages">
        <a href={ABOUT} aria-current={current === "/" ? "page" : undefined}>About</a>
        {Object.entries(NAV).map(([name, text]) => <a key={name} href={pageLink(name)} aria-current={current === pageLink(name) ? "page" : undefined}>{text}</a>)}
        <ThemeSwitch />
      </nav>
    </div></header>
  );
}

export function Footer() {
  return (
    <footer className="site on-carbon"><div className="wrap">
      <div><p className="big">Signal Desk</p><p>Research only, not investment advice.</p></div>
      <Blocks className="foot-blocks" rows={["....oooo", "yyyoo...", "..bbbb.."]} />
      <ul>
        {Object.entries(NAV).map(([name, text]) => <li key={name}><a href={pageLink(name)}>{text}</a></li>)}
        <li><a href={SOURCE}>Source on GitHub</a></li>
      </ul>
    </div></footer>
  );
}

export function Page({ overline, title, lede, current, children }) {
  useEffect(() => { document.title = `${title} · Signal Desk`; }, [title]);
  return (
    <>
      <TopBar current={current} />
      <main className="wrap narrow board">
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

export const Problem = ({ error }) => error && <p className="card s-bad" role="alert">Can’t load the releases: {error}</p>;
export const Loading = () => <p><span className="spinner" />Loading…</p>;
