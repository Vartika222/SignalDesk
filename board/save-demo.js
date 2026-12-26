// Save what the running site shows for the replay day and its companies: `make demo-data`.
import { writeFileSync } from "node:fs";
import { REPLAY_DAY } from "./src/releases.js";

const get = async (path) => {
  const res = await fetch("http://127.0.0.1:8080/api/" + path);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return (await res.json()).releases;
};
const day = await get(`board?day=${REPLAY_DAY}`);
const companies = Object.fromEntries(await Promise.all(
  [...new Set(day.map((r) => r.ticker))].sort().map(async (t) => [t, await get(`company/${encodeURIComponent(t)}`)])));
const unread = [day, ...Object.values(companies)].flat().filter((r) => !r.label).length;
if (!day.length || unread) throw new Error(`${unread} of the releases have no label yet: run \`make board-label\` first`);
writeFileSync(new URL("demo/data.json", import.meta.url), JSON.stringify({ day, companies }, null, 1) + "\n");
console.log(`saved ${day.length} releases and ${Object.keys(companies).length} companies`);
