import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../ingest/cmd/api/web/style.css";
import "./board.css";
import { LABELS, REPLAY_DAY, age, arrived, counts, note, quote } from "./releases.js";

// The public demo (`make demo`) is the replay and its company pages, read from one saved file: no server.
const DEMO = import.meta.env.MODE === "demo";
const SOURCE = "https://github.com/Vartika222/SignalDesk";
const companyLink = (ticker) => (DEMO ? `?company=${encodeURIComponent(ticker)}` : `/company/${encodeURIComponent(ticker)}`);
const et = (iso, options) => new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", ...options }).format(new Date(iso));
const clock = (iso) => et(iso, { hour: "2-digit", minute: "2-digit" });
const dayOf = (iso) => et(iso, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

async function getJSON(url) {
  if (DEMO) {
    const saved = await (await fetch("data.json")).json();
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
function useJSON(url, every) {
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

function Page({ overline, title, lede, current, children }) {
  const link = (href, text) => <a href={href} aria-current={current === href ? "page" : undefined}>{text}</a>;
  useEffect(() => { document.title = `${title} · Signal Desk`; }, [title]);
  return (
    <>
      <section className="band"><div className="wrap narrow">
        <header className="topbar">
          <a className="wordmark" href={DEMO ? "./" : "/"}>Signal Desk</a>
          <nav className="pill-nav" aria-label="Pages">
            {DEMO
              ? <><a href="./" aria-current={current === "/replay" ? "page" : undefined}>Replay</a><a href={SOURCE}>How it’s built</a></>
              : <>{link("/live", "Live")}{link("/replay", "Replay")}{link("/ask", "Ask")}</>}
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
        {DEMO && <span>Saved results from {dayOf(`${REPLAY_DAY}T12:00:00Z`)}, not live data</span>}
      </footer></div>
    </>
  );
}

function Release({ r, when, showCompany = true }) {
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

const NotSure = () => <p className="muted explain">“Not sure” means the release has no clear raise or cut, or points both ways. How often these labels are right is still being tested.</p>;

/** Filter buttons with counts, then the list. */
function Board({ releases, when, empty }) {
  const [only, setOnly] = useState("all");
  const n = counts(releases);
  const shown = only === "all" ? releases : releases.filter((r) => r.label === only);
  return (
    <>
      <div className="filters" role="group" aria-label="Show">
        {Object.entries({ all: "All", raised: "Raised", lowered: "Lowered", not_sure: "Not sure" }).map(([key, text]) => (
          <button key={key} aria-pressed={only === key} onClick={() => setOnly(key)}>{text} <b>{n[key]}</b></button>
        ))}
      </div>
      <NotSure />
      {shown.length
        ? <ul className="releases">{shown.map((r) => <Release key={r.id} r={r} when={when} />)}</ul>
        : <p className="muted">{releases.length ? "None so far." : empty}</p>}
    </>
  );
}

const Problem = ({ error }) => error && <p className="card s-bad" role="alert">Can’t load the board: {error}</p>;
const Loading = () => <p><span className="spinner" />Loading…</p>;

function Watcher({ seconds }) {
  if (seconds == null) return <p className="status">The watcher has never run.</p>;
  return seconds < 120
    ? <p className="status on">Watching the SEC, last checked {age(seconds)} ago</p>
    : <p className="status">The watcher is off. It last checked {age(seconds)} ago, and catches up when it restarts.</p>;
}

function Live() {
  const { data, error } = useJSON("/api/board", 10_000);
  return (
    <Page current="/live" overline="Live board" title="Who just changed their forecast?"
      lede="When an S&P 500 company files its earnings, it shows up here: forecast raised, lowered, or not sure, with the exact sentence.">
      <Problem error={error} />
      {!data && !error && <Loading />}
      {data && <>
        <Watcher seconds={data.seconds_since_check} />
        <Board releases={data.releases} when={(t) => `${dayOf(t)}, ${clock(t)} ET`} empty="No earnings filed since the watcher started." />
      </>}
    </Page>
  );
}

function Replay() {
  const { data, error } = useJSON(`/api/board?day=${REPLAY_DAY}`);
  const [n, setN] = useState(0);
  const [playing, setPlaying] = useState(!matchMedia("(prefers-reduced-motion: reduce)").matches);
  const all = data?.releases ?? [];
  const done = n >= all.length;
  useEffect(() => {
    if (!playing || done) return;
    const timer = setTimeout(() => setN(n + 1), 1000);
    return () => clearTimeout(timer);
  }, [playing, done, n]);
  const shown = arrived(all, n);
  return (
    <Page current="/replay" overline={`Replay · ${dayOf(`${REPLAY_DAY}T12:00:00Z`)}`} title="Who just changed their forecast?"
      lede={`On 2026’s busiest earnings day, ${all.length || "dozens of"} big US companies reported results. Signal Desk reads each report and shows who raised or lowered their forecast, with the sentence that says so.`}>
      <Problem error={error} />
      {!data && !error && <Loading />}
      {data && <>
        <div className="player">
          <button className="btn fill noarrow" onClick={() => { if (done) setN(0); setPlaying(done || !playing); }}>
            {done ? "Play again" : playing ? "Pause" : "Play"}
          </button>
          <input type="range" min="0" max={all.length} value={n} aria-label="Filings shown"
            onChange={(e) => { setPlaying(false); setN(Number(e.target.value)); }} />
          <span className="clock">{shown.length ? `${clock(shown[0].accepted_at)} ET` : "–"}</span>
          <span className="muted">{n} of {all.length}</span>
        </div>
        <p className="muted explain">Sped up to one report a second, in the order the SEC received them. The labels were made afterwards.</p>
        <Board releases={shown} when={(t) => `${clock(t)} ET`} empty="Press play." />
      </>}
    </Page>
  );
}

function Company({ ticker }) {
  const { data, error } = useJSON(`/api/company/${encodeURIComponent(ticker)}`);
  return (
    <Page overline={ticker} title={data?.releases[0].company ?? ticker} lede="Its latest earnings releases, and what each one said about the forecast.">
      <Problem error={error} />
      {!data && !error && <Loading />}
      {data && <NotSure />}
      {data && <ul className="releases">{data.releases.map((r) => <Release key={r.id} r={r} when={dayOf} showCompany={false} />)}</ul>}
    </Page>
  );
}

const [, page, arg] = DEMO
  ? ["", new URLSearchParams(location.search).has("company") ? "company" : "replay", new URLSearchParams(location.search).get("company")]
  : location.pathname.split("/").map(decodeURIComponent);
createRoot(document.getElementById("root")).render(
  page === "company" ? <Company ticker={arg} /> : page === "replay" ? <Replay /> : <Live />,
);
