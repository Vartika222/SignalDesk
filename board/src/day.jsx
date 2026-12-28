import { useEffect, useRef, useState } from "react";
import { LABELS, arrived, columns, quote } from "./releases.js";
import { Label, clock, useJSON } from "./ui.jsx";

/** The busiest day of 2026 as squares that land in the order the SEC received them. Point at one to read it. */
export function Day() {
  const { data } = useJSON("/api/day");
  const all = data?.releases ?? [];
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [n, setN] = useState(null); // null: not started, so the whole day shows
  const [picked, setPicked] = useState(null);
  const box = useRef(null);
  const playing = n != null && n < all.length;
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => { setN(n + 1); setPicked(null); }, 140);
    return () => clearTimeout(timer);
  }, [playing, n]);
  useEffect(() => { // plays once, when it first scrolls into view
    if (!all.length || still) return;
    const seen = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setN((x) => x ?? 0); seen.disconnect(); } }, { threshold: 0.5 });
    seen.observe(box.current);
    return () => seen.disconnect();
  }, [all.length]);
  const here = n == null ? all : arrived(all, n), ids = new Set(here.map((r) => r.id));
  const r = all.find((x) => x.id === picked) ?? here.find((x) => x.label !== "not_sure") ?? here[0];
  return (
    <div className="day" ref={box}>
      <div className="day-top">
        <button className="btn small" onClick={() => { setPicked(null); setN(0); }} disabled={playing || !all.length}>{playing ? "Playing" : "Replay the day"}</button>
        <span className="clock">{here[0] ? `${clock(here[0].accepted_at)} ET` : "05:00 ET"}</span><span className="muted">{here.length} of {all.length || 69}</span>
        <ul className="legend">{Object.entries(LABELS).map(([k, l]) => <li key={k}><i className={`px ${k}`} aria-hidden="true" />{l.text}</li>)}</ul>
      </div>
      <div className="pixel-chart" style={{ "--cols": columns(all).length || 1 }}>
        {columns(all).map((c) => (
          <div className="col" key={c.key}>
            <div className="stack">{c.items.map((x) => (
              <button key={x.id} className={`px ${x.label} ${ids.has(x.id) ? "" : "ghost"}`} aria-pressed={x === r} title={`${x.ticker} ${LABELS[x.label].text}`}
                aria-label={`${x.company}, ${clock(x.accepted_at)} ET, ${LABELS[x.label].text}`} onMouseEnter={() => !playing && setPicked(x.id)} onClick={() => setPicked(x.id)} />
            ))}</div>
            <span className="tick">{c.text}</span>
          </div>
        ))}
      </div>
      <div className="day-read">{r && <><Label r={r} /><a href={r.url} target="_blank" rel="noreferrer">{r.company}</a><span>{r.quote ? `“${quote(r)}”` : "No clear raise or cut in it."}</span></>}</div>
    </div>
  );
}
