import { useEffect, useMemo, useRef, useState } from "react";
import { Pixel } from "./pixels.jsx";
import { COMMANDS, LABELS, NOTABLE, age, away, byCompany, command, counts, dayText, detail, expected, feed, headline, isAbroad, isNews, isTrade, note, others, quote, role, trades as tradesIn, weekOf, weeks, weight } from "./releases.js";
import { ABOUT, ACCOUNT, DEMO, Label, Loading, Problem, ThemeSwitch, clock, dayOf, pageLink, useTape } from "./ui.jsx";
import { FollowButton, NotifySwitch, useAway, useFollows } from "./watch.jsx";

const FILTERS = { all: "All", raised: "Raised", lowered: "Lowered", not_sure: "Not sure", news: "Announcements", trades: "Insider trades", abroad: "India", watch: "Watchlist" };
const isIn = (filter, follows) => ({
  all: (r) => !isTrade(r) || weight(r) >= NOTABLE, // small and pre-planned trades would bury the rest
  news: isNews, trades: isTrade, abroad: isAbroad, watch: (r) => follows.includes(r.ticker),
})[filter] ?? ((r) => r.label === filter);
const PAGE = 150;
const month = (w) => dayText(w.week).split(" ")[1];
const has = (id) => (r) => r.id === id || tradesIn(r).some((t) => t.id === id); // a later trade that day joins the row
const COVERS = "today’s S&P 500 and five large Indian companies";
const shortDay = (t) => dayOf(t).split(", ")[1].replace(/ \d+$/, ""); // "17 Dec"

/** The heartbeat: when the SEC was last checked, what came in today, what is being read, and New York time. */
function Status({ updated, rows }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const day = dayOf(now), hour = 3_600_000;
  const today = useMemo(() => rows.filter((r) => dayOf(r.accepted_at) === day).length, [rows, day]);
  const reading = rows.filter((r) => "label" in r && !r.label && now - Date.parse(r.accepted_at) < 24 * hour).length;
  const ago = updated && (now - Date.parse(updated)) / 1000;
  // The public site is refreshed on a schedule, the app every few seconds.
  const on = ago != null && ago < (DEMO ? 10800 : 120);
  return (
    <span className="state">
      <span className={`feed-state ${on ? "on" : ""}`}>{ago == null ? "SEC never checked" : `SEC checked ${age(ago)} ago`}</span>
      <span className="count">{today} filed today</span>{reading > 0 && <span className="count">{reading} being read</span>}
      <time className="now">{new Date(now).toLocaleTimeString("en-GB", { timeZone: "America/New_York" })} ET</time>
    </span>
  );
}

export function Terminal({ start }) {
  const { data, error } = useTape();
  useEffect(() => { document.title = "Terminal · Signal Desk"; }, []);
  if (data && !data.releases.length && !data.events.length) return <div className="terminal booting"><Problem error={error} /><p className="empty">No filings yet. They show up here as soon as the first one is stored.</p></div>;
  return data
    ? <Desk releases={data.releases} events={data.events} updated={data.updated} start={start} error={error} />
    : <div className="terminal booting"><Problem error={error} />{!error && <Loading />}</div>;
}

/** The rows that arrived since the page was opened, so they can be marked as they slide in. */
function useArrivals(rows) {
  const known = useRef(null), [news, setNews] = useState([]);
  useEffect(() => {
    if (known.current) { const now = rows.filter((r) => !known.current.has(r.id)); if (now.length) setNews(now.map((r) => r.id)); }
    known.current = new Set(rows.map((r) => r.id));
  }, [rows]);
  return news;
}

function Desk({ releases, events, updated, start, error }) {
  const [filter, setFilter] = useState("all");
  const [week, setWeek] = useState(null);
  const [limit, setLimit] = useState(PAGE);
  const [follows, setFollows] = useFollows();
  const rows = useMemo(() => feed(releases, events), [releases, events]);
  const companies = useMemo(() => byCompany(releases), [releases]), filed = useMemo(() => byCompany(rows), [rows]);
  const arrived = useArrivals(rows);
  const [from, dismiss] = useAway(updated);
  const [picked, setPicked] = useState(() => filed.get(start?.toUpperCase())?.[0].id);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState(() => start && !filed.has(start.toUpperCase()) ? `${start} isn’t tracked here. The terminal follows ${COVERS}.` : "");
  const line = useRef(null), list = useRef(null);

  const n = useMemo(() => Object.fromEntries(Object.keys(FILTERS).map((k) => [k, rows.filter(isIn(k, follows)).length])), [rows, follows]);
  const shown = useMemo(() => rows.filter((r) => isIn(filter, follows)(r) && (week == null || weekOf(r.accepted_at) === week)), [rows, filter, week, follows]);
  const days = useMemo(() => [...Map.groupBy(shown.slice(0, limit), (r) => dayOf(r.accepted_at))], [shown, limit]);
  const current = rows.find(has(picked)) ?? shown.find((r) => weight(r) > NOTABLE) ?? rows[0];
  const names = useMemo(() => [...filed].map(([ticker, [r]]) => ({ ticker, name: r.company })), [filed]);
  const soon = useMemo(() => expected(companies, Date.now()), [companies]);

  const show = (f) => { setFilter(f); setLimit(PAGE); };
  const pick = (r) => {
    setPicked(r.id);
    if (r.ticker) history.replaceState(null, "", DEMO ? `?page=terminal&t=${encodeURIComponent(r.ticker)}` : `/terminal?t=${encodeURIComponent(r.ticker)}`);
  };
  const open = (ticker) => pick(filed.get(ticker)[0]);
  const run = (typed) => {
    const c = command(names, typed);
    if (!c) return setProblem(typed.trim() ? `No single company or command matches “${typed.trim()}”.` : "");
    if (c.watch) { setFollows([...new Set([...follows, ...c.watch])]); show("watch"); }
    else if (c.filter) { show(c.filter); setWeek(null); } else open(c.ticker);
    setText(""); setProblem(c.unknown?.length ? `Watching ${c.watch.length} of them. Not covered: ${c.unknown.slice(0, 12).join(", ")}. The terminal follows ${COVERS}.` : "");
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
        <Status updated={updated} rows={rows} />
        <nav className="bar-links" aria-label="Pages"><a href={pageLink("ask")}>{DEMO ? "Answers" : "Ask"}</a>{ACCOUNT.account && <a href={pageLink("account")}>{ACCOUNT.account}</a>}<a href={ABOUT}>About</a><ThemeSwitch /></nav>
      </header>
      {(problem || error) && <p className="problem" role="alert">{problem || `Can’t refresh: ${error}`}</p>}

      <div className="keys" role="group" aria-label="Show">
        {Object.entries(FILTERS).map(([k, name], i) => (
          <button key={k} aria-pressed={filter === k} onClick={() => show(k)}><kbd>{i + 1}</kbd>{LABELS[k] && <Pixel name={k} size={11} className={k} />}{name} <b>{n[k].toLocaleString("en")}</b></button>
        ))}
        {week != null && <button className="chip" onClick={() => setWeek(null)}>Week of {dayText(week)}<Pixel name="cross" size={9} /><span className="sr">Clear</span></button>}
      </div>

      <Away rows={rows} follows={follows} from={from} onPick={pick} onDismiss={dismiss} />

      <section className="pane tape" aria-labelledby="p-tape">
        <h1 id="p-tape">Live feed <span>{shown.length.toLocaleString("en")}</span></h1>
        <div className="scroll" ref={list}>
          {shown.length ? <table>
            <thead><tr><th className="t">ET</th><th className="tk">Ticker</th><th className="co">Company</th><th className="wh">What happened</th><th className="qt">Details</th></tr></thead>
            {days.map(([day, list]) => <tbody key={day}>
              <tr className="date"><th colSpan={5} scope="rowgroup">{day}</th></tr>
              {list.map((r) => (
              <tr key={r.id} className={arrived.includes(r.id) ? "arrived" : undefined} aria-selected={r === current} onClick={() => pick(r)}>
                <td className="t">{clock(r.accepted_at)}</td>
                <td><button>{r.ticker ?? "–"}</button></td><td className="co">{r.company}</td>
                <td className={`call ${r.label ?? ""}`}><Mark r={r} />{headline(r)}</td>
                <td className="qt">{detail(r)}</td>
              </tr>))}
            </tbody>)}
          </table> : <p className="empty">{filter === "watch" ? "You aren’t watching any company yet. Pick one and press Watch." : "Nothing here in this week."}</p>}
          {shown.length > limit && <button className="more" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, shown.length - limit)} more</button>}
        </div>
      </section>

      <Company r={current} list={filed.get(current.ticker) ?? [current]} next={soon.find((e) => e.ticker === current.ticker)} onPick={pick} />
      <Trend releases={releases} week={week} onWeek={(w) => { setWeek(w === week ? null : w); setLimit(PAGE); }} />
      <div className="side">
        <Watchlist follows={follows} setFollows={setFollows} filed={filed} from={from} onOpen={open} current={current.ticker} />
        <Soon soon={soon} follows={follows} onOpen={open} current={current.ticker} />
      </div>

      <footer className="help"><span><kbd>/</kbd> search</span><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>1</kbd>–<kbd>8</kbd> filter</span><span><kbd>W</kbd> watch</span>
        <span className="fine">Calls are still being tested and can be wrong. Not investment advice.</span></footer>
    </div>
  );
}

const Mark = ({ r }) => <Pixel name={r.label ?? (isTrade(r) ? "insider" : "filing")} size={10} />;

/** The few things that mattered since the last visit. Gone once read. */
function Away({ rows, follows, from, onPick, onDismiss }) {
  const { top, rest } = useMemo(() => away(rows, follows, from), [rows, follows, from]);
  if (!top.length) return null;
  return (
    <section className="away" aria-labelledby="p-away">
      <header><h2 id="p-away">While you were away</h2>
        <p>{follows.length ? "Your watchlist" : "All companies"} since {dayOf(from).replace(/ \d+$/, "")}, {clock(from)} ET{rest > 0 && `. ${rest.toLocaleString("en")} more ${rest === 1 ? "filing" : "filings"} below.`}</p>
        <button onClick={onDismiss}>Got it</button></header>
      <ol>{top.map((r) => (
        <li key={r.id}><button onClick={() => onPick(r)}><span className="who"><b>{r.ticker}</b> {r.company}</span><span className={`call ${r.label ?? ""}`}><Mark r={r} />{r.label === "not_sure" ? "Reported, no clear change" : headline(r)}</span>
          <span className="why">{detail(r)}</span></button></li>
      ))}</ol>
    </section>
  );
}

/** How far a release has got: filed, seen by the watcher, read by the model. */
function Stages({ r }) {
  const at = r.label ? 3 : r.status === "queued" ? 1 : 2;
  return <ol className="stages" aria-label="Progress">{["Filed", "Stored", "Read"].map((s, i) => <li key={s} className={i < at ? "done" : ""}>{s}</li>)}</ol>;
}

function Company({ r, list, next, onPick }) {
  const event = isTrade(r) || isNews(r);
  return (
    <section className="pane company on-carbon" aria-label="Selected company" aria-live="polite">
      <header><h2>{r.ticker ?? "New"}</h2>{r.ticker && <FollowButton ticker={r.ticker} />}</header>
      <div className="scroll pad">
        <p className="name">{r.company}</p>
        <p className="line">{event ? <b className="call"><Mark r={r} />{headline(r)}</b> : <Label r={r} />}<time dateTime={r.accepted_at}>{dayOf(r.accepted_at)}, {clock(r.accepted_at)} ET</time></p>
        {!event && !r.label && <Stages r={r} />}
        {isTrade(r) ? <>{tradesIn(r).map((t) => <p key={t.id}>{t.who} ({role(t)}) {t.action === "buy" ? "bought" : "sold"} {Math.round(t.shares).toLocaleString("en")} shares at about ${(t.value / t.shares).toFixed(2)} each. {tradesIn(r).length > 1 && <a href={t.url} target="_blank" rel="noreferrer">SEC.gov</a>}</p>)}
            <p className="muted">{r.planned ? "Planned in advance, so it says little about today." : "Not marked as planned in advance."}</p></>
          : isNews(r) ? <><p>{r.excerpt ?? "Open the filing for the details."}</p>{others(r) && <p className="muted">Also in this filing: {others(r)}.</p>}</>
          : r.quote ? <blockquote><mark>{quote(r)}</mark></blockquote>
          : <p className="muted">{note(r) || "No sentence in it clearly raises or cuts the forecast, so it makes no call."}</p>}
        {isAbroad(r) && <p className="muted">This is the copy filed in the US. India’s stock exchanges get it first, often a day or more earlier.</p>}
        {r.seconds_to_see != null && <p className="muted">Spotted {age(r.seconds_to_see)} after filing.</p>}
        {r.url && tradesIn(r).length === 1 && <p><a href={r.url} target="_blank" rel="noreferrer">Read it on SEC.gov</a></p>}
        <h3>Its filings</h3>
        <ul className="record">
          {next && <li className="next"><span>{dayText(next.day, { year: "numeric" })}</span><span>Next, going by last year</span></li>}
          {list.slice(0, 60).map((x) => <li key={x.id}><button aria-pressed={x === r} onClick={() => onPick(x)}><span>{dayOf(x.accepted_at).split(", ")[1]}</span>
            <span className={`call ${x.label ?? ""}`}><Mark r={x} />{headline(x)}</span></button></li>)}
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

function Watchlist({ follows, setFollows, filed, from, onOpen, current }) {
  const known = follows.filter((t) => filed.has(t));
  return (
    <section className={`pane watch ${known.length ? "" : "none"}`} aria-labelledby="p-watch">
      <h2 id="p-watch">Watchlist <span>{known.length}</span></h2>
      <div className="scroll">
        {known.length ? <ul className="rows">{known.map((t) => {
          const list = filed.get(t), [last] = list, news = list.filter((r) => Date.parse(r.accepted_at) > from).length;
          return <Row key={t} ticker={t} current={current} onOpen={onOpen}>
            <span className={`co ${last.label ?? ""}`}><Mark r={last} />{headline(last)}</span>
            <span className="end">{news ? `${news} new` : shortDay(last.accepted_at)}</span></Row>;
        })}</ul> : <p className="empty">Press Watch on a company. Or add all you own at once: type “watch AAPL, INFY” at the top.</p>}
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
