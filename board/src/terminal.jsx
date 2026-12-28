import { useEffect, useMemo, useRef, useState } from "react";
import { Pixel } from "./pixels.jsx";
import { COMMANDS, LABELS, age, byCompany, command, counts, dayText, expected, note, quote, weekOf, weeks } from "./releases.js";
import { ABOUT, DEMO, Label, Loading, Problem, ThemeSwitch, clock, dayOf, pageLink, useTape } from "./ui.jsx";
import { FollowButton, NotifySwitch, useFollows } from "./watch.jsx";

const FILTERS = { all: "All", raised: "Raised", lowered: "Lowered", not_sure: "Not sure", watch: "Watchlist" };
const PAGE = 150;
const month = (w) => dayText(w.week).split(" ")[1];
const shortDay = (t) => dayOf(t).split(", ")[1].replace(/ \d+$/, ""); // "17 Dec"

function Now() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  return <time className="now">{new Date(now).toLocaleTimeString("en-GB", { timeZone: "America/New_York" })} ET</time>;
}

function Feed({ updated }) {
  const ago = updated && (Date.now() - Date.parse(updated)) / 1000;
  // The public site is refreshed on a schedule, the app every few seconds.
  const on = ago != null && ago < (DEMO ? 10800 : 120);
  return <span className={`feed-state ${on ? "on" : ""}`}>{ago == null ? "SEC never checked" : `SEC checked ${age(ago)} ago`}</span>;
}

export function Terminal({ start }) {
  const { data, error } = useTape();
  useEffect(() => { document.title = "Terminal · Signal Desk"; }, []);
  return data
    ? <Desk releases={data.releases} updated={data.updated} start={start} error={error} />
    : <div className="terminal booting"><Problem error={error} />{!error && <Loading />}</div>;
}

function Desk({ releases, updated, start, error }) {
  const [filter, setFilter] = useState("all");
  const [week, setWeek] = useState(null);
  const [limit, setLimit] = useState(PAGE);
  const [follows, setFollows] = useFollows();
  const companies = useMemo(() => byCompany(releases), [releases]);
  const [picked, setPicked] = useState(() => companies.get(start?.toUpperCase())?.[0].id);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState(() => start && !companies.has(start.toUpperCase()) ? `${start} isn’t tracked here. The terminal follows today’s S&P 500.` : "");
  const line = useRef(null), list = useRef(null);

  const n = useMemo(() => ({ ...counts(releases), watch: releases.filter((r) => follows.includes(r.ticker)).length }), [releases, follows]);
  const shown = useMemo(() => releases.filter((r) =>
    (filter === "all" || (filter === "watch" ? follows.includes(r.ticker) : r.label === filter)) && (week == null || weekOf(r.accepted_at) === week)), [releases, filter, week, follows]);
  const current = releases.find((r) => r.id === picked) ?? shown.find((r) => r.label !== "not_sure") ?? releases[0];
  const names = useMemo(() => [...companies].map(([ticker, [r]]) => ({ ticker, name: r.company })), [companies]);
  const soon = useMemo(() => expected(companies, Date.now()), [companies]);

  const show = (f) => { setFilter(f); setLimit(PAGE); };
  const pick = (r) => {
    setPicked(r.id);
    if (r.ticker) history.replaceState(null, "", DEMO ? `?page=terminal&t=${encodeURIComponent(r.ticker)}` : `/terminal?t=${encodeURIComponent(r.ticker)}`);
  };
  const open = (ticker) => pick(companies.get(ticker)[0]);
  const run = (typed) => {
    const c = command(names, typed);
    if (!c) return setProblem(typed.trim() ? `No single company or command matches “${typed.trim()}”.` : "");
    if (c.filter) { show(c.filter); setWeek(null); } else open(c.ticker);
    setText(""); setProblem("");
  };

  const keys = useRef(null);
  keys.current = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest("input, select, textarea")) return;
    const step = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[e.key];
    if (e.key === "/") line.current.focus();
    else if (step) {
      const at = shown.indexOf(current), next = shown[at < 0 ? 0 : at + step];
      if (!next) return;
      if (at + step >= limit) setLimit(limit + PAGE);
      pick(next);
      requestAnimationFrame(() => list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
    } else if (Object.keys(FILTERS)[Number(e.key) - 1]) show(Object.keys(FILTERS)[Number(e.key) - 1]);
    else if (e.key === "w" && current.ticker) setFollows(follows.includes(current.ticker) ? follows.filter((t) => t !== current.ticker) : [...follows, current.ticker]);
    else return;
    e.preventDefault();
  };
  useEffect(() => { const on = (e) => keys.current(e); addEventListener("keydown", on); return () => removeEventListener("keydown", on); }, []);

  return (
    <div className="terminal">
      <header className="bar">
        <a className="wordmark" href={pageLink("terminal")}>Signal Desk</a>
        <form className="command" onSubmit={(e) => { e.preventDefault(); run(text); }} role="search">
          <span aria-hidden="true">&gt;</span>
          <input ref={line} list="commands" value={text} autoComplete="off" spellCheck="false" aria-label="Company or command" placeholder="Company, ticker or command"
            onChange={(e) => { const v = e.target.value; setProblem(""); v.includes(" · ") ? run(v) : setText(v); }}
            onKeyDown={(e) => { if (e.key === "Escape") { setText(""); setProblem(""); e.target.blur(); } }} />
          <button>Go</button>
          <datalist id="commands">
            {Object.keys(COMMANDS).map((c) => <option key={c} value={c.toUpperCase()} />)}
            {names.map((c) => <option key={c.ticker} value={`${c.ticker} · ${c.name}`} />)}
          </datalist>
        </form>
        <span className="state"><Feed updated={updated} /><Now /></span>
        <nav className="bar-links" aria-label="Pages"><a href={pageLink("ask")}>{DEMO ? "Answers" : "Ask"}</a><a href={ABOUT}>About</a><ThemeSwitch /></nav>
      </header>
      {(problem || error) && <p className="problem" role="alert">{problem || `Can’t refresh: ${error}`}</p>}

      <div className="keys" role="group" aria-label="Show">
        {Object.entries(FILTERS).map(([k, name], i) => (
          <button key={k} aria-pressed={filter === k} onClick={() => show(k)}><kbd>{i + 1}</kbd>{LABELS[k] && <Pixel name={k} size={11} className={k} />}{name} <b>{n[k].toLocaleString("en")}</b></button>
        ))}
        {week != null && <button className="chip" onClick={() => setWeek(null)}>Week of {dayText(week)}<Pixel name="cross" size={9} /><span className="sr">Clear</span></button>}
      </div>

      <section className="pane tape" aria-labelledby="p-tape">
        <h1 id="p-tape">Releases <span>{shown.length.toLocaleString("en")}</span></h1>
        <div className="scroll" ref={list}>
          {shown.length ? <table>
            <thead><tr><th>Date</th><th className="t">ET</th><th>Ticker</th><th className="co">Company</th><th>Forecast</th><th className="qt">In its words</th></tr></thead>
            <tbody>{shown.slice(0, limit).map((r) => (
              <tr key={r.id} aria-selected={r === current} onClick={() => pick(r)}>
                <td>{shortDay(r.accepted_at)}</td><td className="t">{clock(r.accepted_at)}</td>
                <td><button>{r.ticker ?? "–"}</button></td><td className="co">{r.company}</td>
                <td className={`call ${r.label ?? ""}`}>{r.label ? <><Pixel name={r.label} size={10} />{LABELS[r.label].text}</> : r.status === "queued" ? "Just filed" : "Unread"}</td>
                <td className="qt">{quote(r)}</td>
              </tr>
            ))}</tbody>
          </table> : <p className="empty">{filter === "watch" ? "You aren’t watching any company yet. Pick one and press Watch." : "Nothing here in this week."}</p>}
          {shown.length > limit && <button className="more" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, shown.length - limit)} more</button>}
        </div>
      </section>

      <Company r={current} list={companies.get(current.ticker) ?? [current]} next={soon.find((e) => e.ticker === current.ticker)} onPick={pick} />
      <Trend releases={releases} week={week} onWeek={(w) => { setWeek(w === week ? null : w); setLimit(PAGE); }} />
      <Watchlist follows={follows} setFollows={setFollows} companies={companies} soon={soon} onOpen={open} current={current.ticker} />
      <Soon soon={soon} follows={follows} onOpen={open} current={current.ticker} />

      <footer className="help"><span><kbd>/</kbd> search</span><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>1</kbd>–<kbd>5</kbd> filter</span><span><kbd>W</kbd> watch</span>
        <span className="fine">Calls are still being tested and can be wrong. Not investment advice.</span></footer>
    </div>
  );
}

function Company({ r, list, next, onPick }) {
  return (
    <section className="pane company on-carbon" aria-label="Selected company" aria-live="polite">
      <header><h2>{r.ticker ?? "New"}</h2>{r.ticker && <FollowButton ticker={r.ticker} />}</header>
      <div className="scroll pad">
        <p className="name">{r.company}</p>
        <p className="line"><Label r={r} /><time dateTime={r.accepted_at}>{dayOf(r.accepted_at)}, {clock(r.accepted_at)} ET</time></p>
        {r.quote ? <blockquote><mark>{quote(r)}</mark></blockquote>
          : <p className="muted">{note(r) || "No sentence in it clearly raises or cuts the forecast, so it makes no call."}</p>}
        {r.seconds_to_see != null && <p className="muted">Spotted {age(r.seconds_to_see)} after filing.</p>}
        {r.url && <p><a href={r.url} target="_blank" rel="noreferrer">Read it on SEC.gov</a></p>}
        <h3>Its reports</h3>
        <ul className="record">
          {next && <li className="next"><span>{dayText(next.day, { year: "numeric" })}</span><span>Next, going by last year</span></li>}
          {list.map((x) => <li key={x.id}><button aria-pressed={x === r} onClick={() => onPick(x)}><span>{dayOf(x.accepted_at).split(", ")[1]}</span>
            <span className={`call ${x.label ?? ""}`}>{x.label && <Pixel name={x.label} size={10} />}{LABELS[x.label]?.text ?? "Unread"}</span></button></li>)}
        </ul>
      </div>
    </section>
  );
}

function Trend({ releases, week, onWeek }) {
  const list = useMemo(() => weeks(releases), [releases]);
  const top = Math.max(1, ...list.map((w) => w.raised)), low = Math.max(1, ...list.map((w) => w.lowered));
  const [over, setOver] = useState(null);
  const w = list.find((x) => x.week === (over ?? week));
  const n = w ?? counts(releases);
  return (
    <section className="pane trend" aria-labelledby="p-trend">
      <h2 id="p-trend">Raises and cuts by week</h2>
      <p className="read">{w ? `Week of ${dayText(w.week)}` : "All weeks"}: <span className="call raised"><Pixel name="raised" size={10} />{n.raised}</span> <span className="call lowered"><Pixel name="lowered" size={10} />{n.lowered}</span> of {n.all.toLocaleString("en")} reports</p>
      <div className="weeks" style={{ "--rows": `${top}fr ${low}fr` }} onMouseLeave={() => setOver(null)}>
        {list.map((x, i) => (
          <button key={x.week} aria-pressed={x.week === week} onClick={() => onWeek(x.week)} onMouseEnter={() => setOver(x.week)} onFocus={() => setOver(x.week)} onBlur={() => setOver(null)}
            aria-label={`Week of ${dayText(x.week)}: ${x.raised} raised, ${x.lowered} lowered, ${x.all} reports`}>
            <i className="up" style={{ height: `${(100 * x.raised) / top}%` }} /><i className="down" style={{ height: `${(100 * x.lowered) / low}%` }} />
            {i > 0 && month(x) !== month(list[i - 1]) && <span aria-hidden="true">{month(x)}</span>}
          </button>
        ))}
      </div>
    </section>
  );
}

function Row({ ticker, current, onOpen, children }) {
  return <li><button aria-pressed={ticker === current} onClick={() => onOpen(ticker)}><b>{ticker}</b>{children}</button></li>;
}

function Watchlist({ follows, setFollows, companies, soon, onOpen, current }) {
  const known = follows.filter((t) => companies.has(t));
  return (
    <section className="pane watch" aria-labelledby="p-watch">
      <h2 id="p-watch">Watchlist <span>{known.length}</span></h2>
      <div className="scroll">
        {known.length ? <ul className="rows">{known.map((t) => {
          const [last] = companies.get(t), next = soon.find((e) => e.ticker === t);
          return <Row key={t} ticker={t} current={current} onOpen={onOpen}>
            <span className={`call ${last.label ?? ""}`}>{last.label && <Pixel name={last.label} size={10} />}{shortDay(last.accepted_at)}</span>
            <span className="end">{next ? `next ~${dayText(next.day)}` : ""}</span></Row>;
        })}</ul> : <p className="empty">Press Watch on a company to track its reports here.</p>}
        {known.length > 0 && <div className="pad"><NotifySwitch /><button className="more" onClick={() => setFollows([])}>Clear the list</button></div>}
      </div>
    </section>
  );
}

function Soon({ soon, follows, onOpen, current }) {
  return (
    <section className="pane soon" aria-labelledby="p-soon">
      <h2 id="p-soon">Reporting next <span>from last year’s dates</span></h2>
      <div className="scroll"><ul className="rows">{soon.slice(0, 60).map((e) => (
        <Row key={e.ticker} ticker={e.ticker} current={current} onOpen={onOpen}>
          <span className="co">{follows.includes(e.ticker) && <Pixel name="bell" size={10} />}{e.company}</span><span className="end">{dayText(e.day, { weekday: "short" })}</span></Row>
      ))}</ul></div>
    </section>
  );
}
