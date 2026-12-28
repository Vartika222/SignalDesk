import { useState } from "react";
import { Pixel } from "./pixels.jsx";
import { Loading, Page, Problem, dayOf, useJSON } from "./ui.jsx";

const KINDS = {
  right: { text: "Right", badge: "ok", test: (a) => a.answered && a.correct },
  refused: { text: "Rightly refused", badge: "ok", test: (a) => !a.answered && a.correct },
  wrong: { text: "Wrong", badge: "bad", test: (a) => a.answered && !a.correct },
  none: { text: "Gave no answer", badge: "warn", test: (a) => !a.answered && !a.correct },
};
const kindOf = (a) => Object.keys(KINDS).find((k) => KINDS[k].test(a));

function Answer({ a }) {
  const kind = KINDS[kindOf(a)];
  return (
    <li className="release">
      <div className="release-top">
        <b className="who">{a.question}</b><span className={`badge ${kind.badge}`}>{kind.text}</span>
      </div>
      <p className="answer-text">{a.answer}</p>
      {a.claims.map((c, i) => (
        <div key={i}>
          <blockquote>{c.found ? <mark>{c.quote}</mark> : <s>{c.quote}</s>}</blockquote>
          <p className="meta">
            <Pixel name={c.found ? "check" : "cross"} size={11} /> {c.found ? "Quote found in the filing. " : "Quote not in the filing, so the claim was dropped. "}
            {c.found && c.url && <a href={c.url} target="_blank" rel="noreferrer">{a.ticker} {c.form}, {dayOf(c.published_at)}</a>}
          </p>
        </div>
      ))}
      {!a.correct && a.reference && <details className="meta"><summary>What the filing says</summary><blockquote>{a.reference}</blockquote></details>}
    </li>
  );
}

/** Demo only: the hand-graded test answers, wrong ones included. The app has the real /ask page. */
export function Answers() {
  const { data, error } = useJSON("answers.json");
  const [only, setOnly] = useState("all");
  const n = (k) => data.filter(KINDS[k].test).length;
  return (
    <Page current="?page=answers" title="Every answer shows its proof"
      lede="It searches the filings of 10 companies, then a local AI model answers from what it found. Code checks each quote; if it isn’t in the filing, the claim is dropped.">
      <Problem error={error} />
      {!data && !error && <Loading />}
      {data && <>
        <p className="muted explain">These are the first version’s answers to all {data.length} test questions, graded by hand. {n("right") + n("refused")} were
          right, and {n("refused")} of those were questions the filings can’t answer. The mistakes are here too.</p>
        <div className="filters" role="group" aria-label="Show">
          <button aria-pressed={only === "all"} onClick={() => setOnly("all")}>All <b>{data.length}</b></button>
          {Object.entries(KINDS).map(([k, { text }]) => (
            <button key={k} aria-pressed={only === k} onClick={() => setOnly(k)}>{text} <b>{n(k)}</b></button>
          ))}
        </div>
        <ul className="releases">{data.filter((a) => only === "all" || kindOf(a) === only).map((a) => <Answer key={a.id} a={a} />)}</ul>
      </>}
    </Page>
  );
}
