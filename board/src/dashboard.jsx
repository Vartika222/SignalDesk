import { useState } from "react";
import { useFollows } from "./alerts.jsx";
import { Legend, PixelChart } from "./day.jsx";
import { Pixel } from "./pixels.jsx";
import { LABELS, REPLAY_DAY, age, counts, recent } from "./releases.js";
import { DEMO, Label, Loading, Page, Problem, Release, clock, companyLink, dayOf, pageLink, useJSON } from "./ui.jsx";

const DAY = dayOf(`${REPLAY_DAY}T12:00:00Z`);

export function Dashboard() {
  const [live, setLive] = useState(!DEMO);
  const { data, error } = useJSON(live ? "/api/board" : `/api/board?day=${REPLAY_DAY}`, live ? 10_000 : undefined);
  return (
    <Page current={pageLink("dashboard")} wide title="Dashboard"
      lede={live ? "Earnings releases from the last 14 days, as the SEC published them." : `Every earnings release on ${DAY}, 2026’s busiest day.`}>
      {!DEMO && <div className="filters" role="group" aria-label="Period">
        <button aria-pressed={live} onClick={() => setLive(true)}>Last 14 days</button>
        <button aria-pressed={!live} onClick={() => setLive(false)}>{DAY}</button>
      </div>}
      <Problem error={error} />
      {!data && !error && <Loading />}
      {data && <Panels key={live} live={live} data={data} />}
    </Page>
  );
}

function Panels({ live, data }) {
  const releases = live ? recent(data.releases, Date.now()) : data.releases;
  const n = counts(releases);
  const calls = releases.filter((r) => r.label === "raised" || r.label === "lowered");
  const [picked, setPicked] = useState(null);
  const shown = releases.find((r) => r.id === picked) ?? calls[0] ?? releases[0];
  const when = (t) => (live ? `${dayOf(t)}, ${clock(t)} ET` : `${clock(t)} ET`);
  if (!releases.length) return <p className="muted">No earnings releases in the last 14 days. Try the busiest day instead.</p>;
  return (
    <div className="dash">
      <dl className="tally">
        <div><dt>Releases</dt><dd>{n.all}</dd></div>
        {Object.entries(LABELS).map(([k, l]) => <div key={k}><dt><Pixel name={k} size={12} />{l.text}</dt><dd>{n[k]}</dd></div>)}
      </dl>

      <section className="card chart" aria-labelledby="when">
        <div className="card-top"><h2 id="when">{live ? "When they were filed" : "Filed by hour, US Eastern time"}</h2><Legend /></div>
        <PixelChart releases={releases} by={live ? "day" : "hour"} selected={shown.id} onSelect={setPicked} />
      </section>

      <section className="picked" aria-label="Selected release" aria-live="polite">
        <div className="card-top"><Label r={shown} /><time dateTime={shown.accepted_at}>{when(shown.accepted_at)}</time></div>
        <h2>{shown.company}</h2>
        {shown.quote
          ? <blockquote><mark>{shown.quote.replace(/^[^\p{L}\p{N}$"“(]+/u, "")}</mark></blockquote>
          : <p>{shown.label ? "No sentence in it clearly raises or cuts the forecast, so it makes no call." : "Not read yet."}</p>}
        <p className="links">
          {shown.url && <a href={shown.url} target="_blank" rel="noreferrer">Read it on SEC.gov</a>}
          {shown.ticker && <a href={companyLink(shown.ticker)}>All {shown.ticker} releases</a>}
        </p>
      </section>

      <section className="calls" aria-labelledby="calls">
        <h2 id="calls" className="h-md">Raises and cuts</h2>
        {calls.length
          ? <ul className="releases">{calls.map((r) => <Release key={r.id} r={r} when={when} />)}</ul>
          : <p className="muted">None in this period.</p>}
      </section>

      <aside className="side">
        <Following releases={releases} when={when} />
        <section className="card">
          <h2>Can you trust it?</h2>
          <p>Raised and lowered calls are still being tested. An earlier version got 88 of 100 raises right, just short of the 90 it needed.</p>
          <p>The new version is scored on releases from January to March 2027.</p>
        </section>
        {live && <section className="card"><h2>SEC watcher</h2>
          <p className={`status ${data.seconds_since_check != null && data.seconds_since_check < 120 ? "on" : ""}`}>
            {data.seconds_since_check == null ? "Has never run" : data.seconds_since_check < 120 ? `On, checked ${age(data.seconds_since_check)} ago` : `Off, last checked ${age(data.seconds_since_check)} ago`}</p>
        </section>}
      </aside>
    </div>
  );
}

function Following({ releases, when }) {
  const [follows] = useFollows();
  const theirs = releases.filter((r) => follows.includes(r.ticker));
  return (
    <section className="card">
      <h2>Your companies</h2>
      {!follows.length ? <p>You don’t follow any yet.</p>
        : !theirs.length ? <p>Nothing from {follows.join(", ")} in this period.</p>
        : <ul className="mini">{theirs.map((r) => <li key={r.id}><a href={companyLink(r.ticker)}>{r.ticker}</a><span>{when(r.accepted_at)}</span><Label r={r} /></li>)}</ul>}
      <a className="btn" href={pageLink("alerts")}><Pixel name="bell" />{follows.length ? "Change who you follow" : "Follow a company"}</a>
    </section>
  );
}
