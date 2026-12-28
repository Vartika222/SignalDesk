import { LABELS, columns, counts } from "./releases.js";
import { clock } from "./ui.jsx";

/** One square per filing, stacked where it landed. `selected` and `onSelect` make the squares buttons. */
export function PixelChart({ releases, by, selected, onSelect }) {
  const cols = columns(releases, by);
  const order = cols.flatMap((c) => c.items);
  const step = (e) => {
    const move = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (!move) return;
    e.preventDefault();
    const next = order[order.findIndex((r) => r.id === selected) + move];
    if (next) { onSelect(next.id); e.currentTarget.querySelector(`[data-id="${next.id}"]`)?.focus(); }
  };
  const name = (r) => `${r.ticker ?? r.company}, ${clock(r.accepted_at)} ET, ${LABELS[r.label]?.text ?? "not read yet"}`;
  return (
    <div className="pixel-chart" style={{ "--cols": cols.length }} onKeyDown={onSelect && step} role={onSelect ? "group" : "img"}
      aria-label={`${releases.length} filings by ${by === "hour" ? "hour, US Eastern time" : "day"}: ${describe(releases)}`}>
      {cols.map((c) => (
        <div className="col" key={c.key}>
          <div className="stack">
            {c.items.map((r) => (onSelect
              ? <button key={r.id} data-id={r.id} className={`px ${r.label ?? "unread"}`} aria-pressed={r.id === selected} aria-label={name(r)} title={name(r)}
                  tabIndex={r.id === selected ? 0 : -1} onClick={() => onSelect(r.id)} onMouseEnter={() => onSelect(r.id)} />
              : <i key={r.id} className={`px ${r.label ?? "unread"}`} />))}
          </div>
          <span className="tick">{c.text}</span>
        </div>
      ))}
    </div>
  );
}

const describe = (releases) => { const n = counts(releases); return `${n.raised} raised, ${n.lowered} lowered, ${n.not_sure} not sure`; };

export function Legend() {
  return <ul className="legend">{Object.entries(LABELS).map(([k, l]) => <li key={k}><i className={`px ${k}`} aria-hidden="true" />{l.text}</li>)}</ul>;
}
