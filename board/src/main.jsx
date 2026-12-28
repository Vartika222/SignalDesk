import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../ingest/cmd/api/web/style.css";
import "./board.css";
import { Alerts, FollowButton, Notifier } from "./alerts.jsx";
import { Answers } from "./answers.jsx";
import { Dashboard } from "./dashboard.jsx";
import { Landing } from "./landing.jsx";
import { REPLAY_DAY, age, arrived, counts } from "./releases.js";
import { DEMO, Loading, Page, Problem, Release, clock, dayOf, pageLink, useJSON } from "./ui.jsx";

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

function Watcher({ seconds }) {
  if (seconds == null) return <p className="status">The watcher has never run.</p>;
  return seconds < 120
    ? <p className="status on">Watching the SEC, last checked {age(seconds)} ago</p>
    : <p className="status">The watcher is off. It last checked {age(seconds)} ago, and catches up when it restarts.</p>;
}

function Live() {
  const { data, error } = useJSON("/api/board", 10_000);
  return (
    <Page current="/live" title="Who just changed their forecast?"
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
    <Page current={pageLink("replay")} overline={`Replay · ${dayOf(`${REPLAY_DAY}T12:00:00Z`)}`} title="Who just changed their forecast?"
      lede={`On 2026’s busiest earnings day, ${all.length || "dozens of"} big US companies reported results. Signal Desk reads each report and shows who raised or lowered their forecast, with the sentence that says so.`}>
      <Problem error={error} />
      {!data && !error && <Loading />}
      {data && <>
        <div className="player">
          <button className="btn fill" onClick={() => { if (done) setN(0); setPlaying(done || !playing); }}>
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
      {data && <FollowButton ticker={ticker} />}
      {data && <NotSure />}
      {data && <ul className="releases">{data.releases.map((r) => <Release key={r.id} r={r} when={dayOf} showCompany={false} />)}</ul>}
    </Page>
  );
}

// The app has real addresses (/company/JBL); the demo is one file, so it uses ?company=JBL and ?page=alerts.
const query = new URLSearchParams(location.search);
const [page, arg] = DEMO
  ? query.has("company") ? ["company", query.get("company")] : [query.get("page") ?? ""]
  : location.pathname.split("/").slice(1).map(decodeURIComponent);
const pages = { "": <Landing />, dashboard: <Dashboard />, live: <Live />, company: <Company ticker={arg} />, replay: <Replay />, alerts: <Alerts />, answers: <Answers /> };

createRoot(document.getElementById("root")).render(<>{!DEMO && <Notifier />}{pages[page] ?? <Landing />}</>);
