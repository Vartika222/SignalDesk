import { useEffect, useState } from "react";
import { REPLAY_DAY, alertsFor, findTicker, fresh, quote } from "./releases.js";
import { Pixel } from "./pixels.jsx";
import { DEMO, Loading, Page, Problem, Release, clock, dayOf, pageLink, useJSON } from "./ui.jsx";

/** State kept in this browser and shared between its tabs. There are no accounts. */
function useStored(key, initial) {
  const name = `signaldesk.${key}`;
  const read = () => { try { return JSON.parse(localStorage.getItem(name)) ?? initial; } catch { return initial; } };
  const [value, setValue] = useState(read);
  useEffect(() => {
    const sync = (e) => { if (!e.key || e.key === name) setValue(read()); };
    addEventListener("storage", sync);
    addEventListener("signaldesk", sync); // "storage" fires in the other tabs only
    return () => { removeEventListener("storage", sync); removeEventListener("signaldesk", sync); };
  }, []);
  return [value, (v) => { localStorage.setItem(name, JSON.stringify(v)); dispatchEvent(new Event("signaldesk")); }];
}

export const useFollows = () => useStored("follows", []);
const canNotify = "Notification" in window;

/** Watches the board on every page of the app and pops a notification for each new release you follow.
 *  shortcut: works only while a Signal Desk tab is open; alerts with the browser closed need email or web push. */
export function Notifier() {
  const [on] = useStored("notify", false);
  return on && canNotify && Notification.permission === "granted" ? <Watch /> : null;
}

function Watch() {
  const { data } = useJSON("/api/board", 10_000);
  const [follows] = useFollows();
  const [seen, setSeen] = useStored("seen", null);
  useEffect(() => {
    if (!data) return;
    const next = fresh(data.releases, follows, seen);
    if (String(next.seen) !== String(seen)) setSeen(next.seen);
    for (const r of next.news) {
      const what = r.label === "not_sure" ? "reported earnings: no clear forecast change" : `${r.label} its forecast`;
      // The tag makes several open tabs show one notification, not one each.
      const n = new Notification(`${r.ticker} ${what}`, { body: quote(r) ?? r.company, tag: r.id });
      n.onclick = () => window.open(r.url, "_blank", "noreferrer");
    }
  }, [data]);
  return null;
}

export function FollowButton({ ticker }) {
  const [follows, setFollows] = useFollows();
  const following = follows.includes(ticker);
  return (
    <button className="btn follow" aria-pressed={following}
      onClick={() => setFollows(following ? follows.filter((t) => t !== ticker) : [...follows, ticker])}>
      <Pixel name={following ? "check" : "bell"} />{following ? "Following" : `Follow ${ticker}`}
    </button>
  );
}

function NotifySwitch() {
  const [on, setOn] = useStored("notify", false);
  const [, setSeen] = useStored("seen", null);
  const [permission, setPermission] = useState(canNotify ? Notification.permission : "unsupported");
  if (permission === "unsupported") return <p className="muted">This browser can’t show notifications.</p>;
  if (permission === "denied") return <p className="card s-warn">Notifications are blocked for this site. Allow them in your browser’s site settings, then reload.</p>;
  const active = on && permission === "granted";
  const turnOn = async () => {
    const answer = await Notification.requestPermission();
    setPermission(answer);
    if (answer !== "granted") return;
    setSeen(null); // start from now: what is already on the board is not news
    setOn(true);
    new Notification("Signal Desk alerts are on", { body: "You’ll hear when a company you follow reports earnings." });
  };
  return (
    <div className="notify">
      <button className={`btn ${active ? "" : "fill"}`} onClick={active ? () => setOn(false) : turnOn}>
        {active ? "Turn off notifications" : "Turn on notifications"}
      </button>
      <span className="muted">{active ? "On. Keep a Signal Desk tab open to get them." : "They pop up on this computer while a Signal Desk tab is open."}</span>
    </div>
  );
}

export function Alerts() {
  const board = useJSON(DEMO ? `/api/board?day=${REPLAY_DAY}` : "/api/board", DEMO ? undefined : 10_000);
  const { data: list } = useJSON("/api/followable");
  const [follows, setFollows] = useFollows();
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const companies = list?.companies ?? [];
  const add = (e) => {
    e.preventDefault();
    const ticker = findTicker(companies, text);
    if (!ticker) return setProblem(`No single company matches “${text}”. Pick one from the list.`);
    if (!follows.includes(ticker)) setFollows([...follows, ticker]);
    setText(""); setProblem("");
  };
  const alerts = board.data ? alertsFor(board.data.releases, follows) : [];
  const when = (t) => (DEMO ? `${clock(t)} ET` : `${dayOf(t)}, ${clock(t)} ET`);
  return (
    <Page current={pageLink("alerts")} title="Only hear about your companies"
      lede="On 29 October 2026, 28 companies reported in the single hour after 4 pm. Follow the ones you care about and skip the rest.">
      <form className="follow-form" onSubmit={add}>
        <label className="field">Follow a company
          <input list="companies" value={text} onChange={(e) => { setText(e.target.value); setProblem(""); }} placeholder="Xerox or XRX" autoComplete="off" />
        </label>
        <datalist id="companies">{companies.map((c) => <option key={c.ticker} value={`${c.ticker} · ${c.name}`} />)}</datalist>
        <button className="btn fill" disabled={!companies.length || !text.trim()}>Follow</button>
      </form>
      {problem && <p role="alert" className="problem">{problem}</p>}
      {follows.length > 0 && <ul className="follows" aria-label="Companies you follow">
        {follows.map((t) => <li key={t}><button onClick={() => setFollows(follows.filter((f) => f !== t))} aria-label={`Stop following ${t}`}>{t}<Pixel name="cross" size={10} /></button></li>)}
      </ul>}
      {DEMO
        ? <p className="muted">In the full app these pop up as browser notifications. This demo shows the alerts you would have had that day.</p>
        : <NotifySwitch />}
      <h2 className="h-md alerts-head">{follows.length ? "Alerts for the companies you follow" : "You follow nobody yet, so here is every raise and cut"}</h2>
      <Problem error={board.error} />
      {!board.data && !board.error && <Loading />}
      {board.data && (alerts.length
        ? <ul className="releases">{alerts.map((r) => <Release key={r.id} r={r} when={when} />)}</ul>
        : <p className="muted">{follows.length ? "Nothing from them yet." : "None so far."}</p>)}
      <section className="card usecase">
        <h2>Who it’s for</h2>
        <p>Picture an analyst or reporter who covers 10 companies. In earnings season dozens report on the same day, and the
          forecast change can be one line in a long release. Signal Desk shows only their companies, says which ones raised or
          cut the forecast, and quotes the line. When a release isn’t clear, it says “not sure” so they know to read it themselves.</p>
      </section>
    </Page>
  );
}
