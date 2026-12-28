import { useEffect, useMemo, useRef, useState } from "react";
import { Day } from "./day.jsx";
import { Blocks, Checker, Pixel, SHAPES } from "./pixels.jsx";
import { EXAMPLES, LABELS, counts, quote } from "./releases.js";
import { DEMO, Footer, TopBar, clock, companyLink, dayOf, pageLink, useTape } from "./ui.jsx";

const ORDER = ["filing", "raised", "lowered", "not_sure"];
const NAMES = { filing: "Filing", raised: "Raised", lowered: "Lowered", not_sure: "Not sure" };
const shapes = Object.fromEntries(ORDER.map((k) => [k, SHAPES[k]]));

function Caption({ shape }) {
  const e = EXAMPLES[shape];
  if (shape === "filing") return <p>A company files its earnings with the SEC. The forecast can be one line in twenty pages.</p>;
  if (shape === "not_sure") return <p>On 29 October 2026, 49 of 69 releases had no clear raise or cut. It says so instead of guessing.</p>;
  return <p><a href={e.url} target="_blank" rel="noreferrer">{e.company}</a>: “{e.quote}”</p>;
}

function Model() {
  const canvas = useRef(null), model = useRef(null), touched = useRef(false);
  const [shape, setShape] = useState("filing");
  const [ready, setReady] = useState(false);
  const pick = (k) => { touched.current = true; setShape(k); };
  useEffect(() => {
    let gone = false, timer;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const next = () => { touched.current = true; setShape((s) => ORDER[(ORDER.indexOf(s) + 1) % ORDER.length]); };
    import("./model.js").then(({ start }) => {
      if (gone) return;
      model.current = start(canvas.current, shapes, { still, onClick: next });
      setReady(true);
      if (!still) timer = setTimeout(() => { if (!touched.current) setShape("raised"); }, 3200); // the story once: filed, then read
    }).catch(() => {}); // no WebGL: the flat pixel shape stays
    return () => { gone = true; clearTimeout(timer); model.current?.stop(); model.current = null; };
  }, []);
  useEffect(() => { model.current?.show(shape); }, [shape, ready]);
  return (
    <div className="stage">
      <Checker />
      <Blocks className="b1" rows={["kkkoooyyyyyy"]} />
      <Blocks className="b2" rows={["...ykko", "bbbb..."]} />
      <Blocks className="b3" rows={["....kkkkoooo", "yyyyook....."]} />
      <Blocks className="b4" rows={["oo", "ok", ".k"]} />
      {!ready && <Pixel name={shape} size={260} className="flat" />}
      <canvas ref={canvas} role="img" aria-label={`3D model made of metal pixels: ${NAMES[shape].toLowerCase()}. Drag to turn it.`} />
      <div className="stage-foot">
        <div className="picker" role="group" aria-label="Shape of the model">
          {ORDER.map((k) => <button key={k} aria-pressed={k === shape} onClick={() => pick(k)}><Pixel name={k} />{NAMES[k]}</button>)}
        </div>
        <div className="caption" aria-live="polite"><Caption shape={shape} /></div>
      </div>
    </div>
  );
}

/** The latest raises and cuts, running past like a ticker. */
function Ticker({ calls }) {
  const row = calls.slice(0, 24).map((r) => <a key={r.id} href={companyLink(r.ticker)} tabIndex={-1} className={`call ${r.label}`}><Pixel name={r.label} size={10} /><b>{r.ticker}</b> {LABELS[r.label].text} {dayOf(r.accepted_at).split(", ")[1].replace(/ \d+$/, "")}</a>);
  return <div className="ticker" aria-hidden="true"><div>{row}</div><div>{row}</div></div>;
}

function Latest({ releases, calls, updated }) {
  const n = counts(releases);
  return (
    <section className="section wrap" aria-labelledby="latest">
      <div className="head">
        <p className="overline">The tape / 2026</p>
          <h2 id="latest" className="h-lg">Every report, all&nbsp;year</h2>
        <p className="lede">{n.all.toLocaleString("en")} S&amp;P 500 earnings releases since January 2026. {n.raised} clearly raised a forecast and {n.lowered} cut one.{updated && ` The SEC was last checked on ${dayOf(updated).split(", ")[1]} at ${clock(updated)} ET.`}</p>
      </div>
      <ul className="latest">{calls.slice(0, 7).map((r) => (
        <li key={r.id}><a href={companyLink(r.ticker)}><time>{dayOf(r.accepted_at).split(", ")[1]}</time><b>{r.ticker}</b><span className={`call ${r.label}`}><Pixel name={r.label} size={11} />{LABELS[r.label].text}</span><span className="qt">{quote(r)}</span></a></li>
      ))}</ul>
      <p className="center"><a className="btn fill" href={pageLink("terminal")}>Track them in the terminal</a></p>
    </section>
  );
}

function BusiestDay() {
  return (
    <section className="section wrap" id="day" aria-labelledby="day-title">
      <div className="head">
        <p className="overline">Busiest day / 29 October</p>
          <h2 id="day-title" className="h-lg">69 reports in one day</h2>
        <p className="lede">29 October 2026 was the year’s busiest. Each square is one company, landing in the order the SEC received it. Twenty clearly raised or cut their forecast.</p>
      </div>
      <Day />
    </section>
  );
}

function Proof() {
  const e = EXAMPLES.lowered;
  return (
    <section className="section wrap" id="how" aria-labelledby="proof">
      <div className="head">
        <p className="overline">Proof</p>
        <h2 id="proof" className="h-lg">No line, no&nbsp;claim</h2>
        <p className="lede">Every call comes with the sentence behind it, copied from the filing. Plain code checks that the sentence is really there.</p>
      </div>
      <div className="split">
        <figure className="paper">
          <figcaption>Xerox, earnings release, 29 October 2026</figcaption>
          <div className="lines" aria-hidden="true"><i /><i /><i style={{ width: "72%" }} /></div>
          <blockquote><mark>{e.quote}</mark></blockquote>
          <div className="lines" aria-hidden="true"><i /><i style={{ width: "88%" }} /><i /><i style={{ width: "40%" }} /></div>
        </figure>
        <div className="dark on-carbon">
          <h3>What Signal Desk says</h3>
          <Pixel name="lowered" size={104} />
          <p className="say">XRX lowered</p>
          <ul>
            <li><Pixel name="check" />The wording rules read it as a cut</li>
            <li><Pixel name="check" />The AI model, asked separately, agrees</li>
            <li><Pixel name="check" />The sentence is in the filing</li>
          </ul>
          <p>If the rules and the model disagree, it says “not sure”.</p>
        </div>
      </div>
    </section>
  );
}

function Ask() {
  return (
    <section className="section wrap" aria-labelledby="ask">
      <div className="split">
        <div className="dark on-carbon chat">
          <p className="q">What were Apple’s total net sales for fiscal 2026?</p>
          <p className="a">$478,834 million.<span>“Total net sales | $478,834”</span><em><Pixel name="check" size={12} />Found in Apple’s 10-K</em></p>
          <p className="q">What will its share price be next year?</p>
          <p className="a">The filings don’t say.</p>
        </div>
        <div className="words">
          <h2 id="ask" className="h-md">Ask the filings a question</h2>
          <p className="lede">It searches the reports of 10 large companies and answers from the lines it finds. When the answer isn’t there, it tells you.</p>
          <a className="btn" href={pageLink("ask")}>{DEMO ? "See 55 graded answers" : "Ask a question"}</a>
        </div>
      </div>
    </section>
  );
}

const SCORES = [
  ["Refused questions the filings can’t answer", 10, 10],
  ["Quotes really in the cited passage", 46, 53],
  ["Answers graded right by hand", 37, 55],
];
function Scores() {
  return (
    <section className="section wrap" aria-labelledby="scores">
      <div className="head">
        <p className="overline">Test scores</p>
          <h2 id="scores" className="h-lg">Marked by hand, misses&nbsp;included</h2>
        <p className="lede">The first version’s answers to 55 test questions it had never seen. On 55 new ones, the newer version got 46 right and the first got 41. That gap is too small to prove it’s better.</p>
      </div>
      <dl className="scores">{SCORES.map(([what, n, of]) => (
        <div key={what}><dt>{what}</dt>
          <dd><span className="bar" aria-hidden="true">{Array.from({ length: 20 }, (_, i) => <i key={i} className={i < Math.round((20 * n) / of) ? "on" : ""} />)}</span><b>{n} of {of}</b></dd></div>
      ))}</dl>
      <p className="lede limits">Its most common mistake is a real quote about the wrong thing, such as one division’s sales instead of the whole company’s. Always open the filing before you rely on an answer.</p>
    </section>
  );
}

export function Landing() {
  const { data } = useTape();
  const releases = data?.releases ?? [];
  const calls = useMemo(() => releases.filter((r) => r.ticker && (r.label === "raised" || r.label === "lowered")), [releases]);
  useEffect(() => { document.title = "Signal Desk · Who just changed their forecast?"; }, []);
  return (
    <div className="landing">
      <TopBar current="/" />
      <Ticker calls={calls} />
      <main>
        <section className="hero wrap">
          <p className="overline">S&amp;P 500 earnings</p>
          <h1 className="h-display">Raised, lowered, or&nbsp;not&nbsp;sure</h1>
          <p className="lede">Signal Desk reads every S&amp;P 500 earnings release, tells you who raised or cut their forecast, and shows the exact sentence.</p>
          <div className="cluster"><a className="btn fill" href={pageLink("terminal")}>Open the terminal</a><a className="btn" href="#how">How it works</a></div>
          <Model />
        </section>
        {releases.length > 0 && <Latest releases={releases} calls={calls} updated={data.updated} />}
        <BusiestDay />
        <Proof />
        <Ask />
        <Scores />
      </main>
      <Footer />
    </div>
  );
}
