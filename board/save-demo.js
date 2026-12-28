// Save the replay day the landing page shows: `make demo-data`. The tape is saved by `signaldesk tape`.
import { writeFileSync } from "node:fs";
import { REPLAY_DAY } from "./src/releases.js";

const res = await fetch(`http://127.0.0.1:8080/api/board?day=${REPLAY_DAY}`);
if (!res.ok) throw new Error(res.status);
const { releases } = await res.json();
if (!releases.length || releases.some((r) => !r.label)) throw new Error("some of the day has no label yet: run `make board-label` first");
writeFileSync(new URL("demo/day.json", import.meta.url), JSON.stringify({ releases }, null, 1) + "\n");
console.log(`saved ${releases.length} releases`);
