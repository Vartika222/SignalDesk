import { useEffect, useState } from "react";
import { detail, feed, fresh, headline, isNews, isTrade, recent, visit } from "./releases.js";
import { Pixel } from "./pixels.jsx";
import { useTape } from "./ui.jsx";

/** What this browser keeps under a name. A browser that blocks storage throws: then it keeps nothing. */
export const stored = (key, initial) => { try { return JSON.parse(localStorage.getItem(`signaldesk.${key}`)) ?? initial; } catch { return initial; } };

/** State kept in this browser and shared between its tabs. Signed-in people's watchlist is copied to their account: account.jsx. */
export function useStored(key, initial) {
  const name = `signaldesk.${key}`;
  const read = () => stored(key, initial);
  const [value, setValue] = useState(read);
  useEffect(() => {
    const sync = (e) => { if (!e.key || e.key === name) setValue(read()); };
    addEventListener("storage", sync);
    addEventListener("signaldesk", sync); // "storage" fires in the other tabs only
    return () => { removeEventListener("storage", sync); removeEventListener("signaldesk", sync); };
  }, []);
  return [value, (v) => {
    try { localStorage.setItem(name, JSON.stringify(v)); } catch { return setValue(v); } // storage blocked: it lasts until you leave
    dispatchEvent(new Event("signaldesk"));
  }];
}

export const useFollows = () => useStored("follows", []);
const canNotify = "Notification" in window;

/** Watches the tape on every page and pops a notification for each new release you follow.
 *  shortcut: works only while a Signal Desk tab is open; alerts with the browser closed need email or web push. */
export function Notifier() {
  const [on] = useStored("notify", false);
  return on && canNotify && Notification.permission === "granted" ? <Watch /> : null;
}

function Watch() {
  const { data } = useTape();
  const [follows] = useFollows();
  const [seen, setSeen] = useStored("notified", null);
  useEffect(() => {
    if (!data) return;
    const next = fresh(recent(feed(data.releases, data.events), Date.now()), follows, seen);
    if (String(next.seen) !== String(seen)) setSeen(next.seen);
    for (const r of next.news) {
      const what = isNews(r) || isTrade(r) ? `· ${headline(r)}` : r.label === "not_sure" ? "reported earnings: no clear forecast change" : `${r.label} its forecast`;
      // The tag makes several open tabs show one notification, not one each.
      const n = new Notification(`${r.ticker} ${what}`, { body: detail(r) || r.company, tag: r.id });
      n.onclick = () => window.open(r.url, "_blank", "noreferrer");
    }
  }, [data]);
  return null;
}

/** When the last visit ended: [from, dismiss]. A visit lasts while the page is on screen. */
export function useAway(updated) {
  const [last, setLast] = useStored("visit", null);
  const now = Math.min(Date.now(), Date.parse(updated) || Date.now()); // what the SEC published later has not been seen
  useEffect(() => {
    const look = () => { if (!document.hidden) setLast(visit(stored("visit", null), now)); };
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [updated]);
  return [last?.from ?? visit(null, now).from, () => setLast({ from: now, seen: now })];
}

export function FollowButton({ ticker }) {
  const [follows, setFollows] = useFollows();
  const following = follows.includes(ticker);
  return (
    <button className="btn small" aria-pressed={following}
      onClick={() => setFollows(following ? follows.filter((t) => t !== ticker) : [...follows, ticker])}>
      <Pixel name={following ? "check" : "bell"} />{following ? "Watching" : "Watch"}
    </button>
  );
}

export function NotifySwitch() {
  const [on, setOn] = useStored("notify", false);
  const [, setSeen] = useStored("notified", null);
  const [permission, setPermission] = useState(canNotify ? Notification.permission : "unsupported");
  if (permission === "unsupported") return <p className="muted">This browser can’t show notifications.</p>;
  if (permission === "denied") return <p className="muted">Notifications are blocked for this site. Allow them in your browser’s site settings, then reload.</p>;
  const active = on && permission === "granted";
  const turnOn = async () => {
    const answer = await Notification.requestPermission();
    setPermission(answer);
    if (answer !== "granted") return;
    setSeen(null); // start from now: what is already on the board is not news
    setOn(true);
    new Notification("Signal Desk alerts are on", { body: "You’ll hear when a company you watch files something that matters." });
  };
  return (
    <div className="notify">
      <button className={"btn small"} onClick={active ? () => setOn(false) : turnOn}>
        {active ? "Notifications on" : "Notify me"}
      </button>
      <span className="muted">{active ? "Click to turn off." : "Pops up while a Signal Desk tab is open."}</span>
    </div>
  );
}

