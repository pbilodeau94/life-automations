#!/usr/bin/env node
// Checks config.js before you deploy: every job names a real recipe, every "env:NAME" and
// "${NAME}" is set, and each recipe's secrets are there. Reads .env and the environment.
// Values are never printed. Usage: npm run check  (CONFIG=examples/media.js npm run check)
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDotEnv } from "../runtime/file-kv.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
loadDotEnv(join(root, ".env"));
const { prepare } = await import("../src/core/engine.js");
const config = (await import(process.env.CONFIG ? join(process.cwd(), process.env.CONFIG) : "../config.js")).default;

const NEEDS = {
  "notion-todoist": ["NOTION_TOKEN", "TODOIST_TOKEN"], "activity-checkoff": ["NOTION_TOKEN", "STRAVA_CLIENT_ID", "STRAVA_CLIENT_SECRET"],
  capture: ["NOTION_TOKEN", "CAPTURE_TOKEN"], stats: ["NOTION_TOKEN", "GITHUB_GIST_TOKEN"], "hevy-progression": ["HEVY_API_KEY"],
};
const refs = (v, out = new Set()) => {
  if (typeof v === "string") { if (v.startsWith("env:")) out.add(v.slice(4)); for (const m of v.matchAll(/\$\{([A-Z0-9_]+)\}/g)) out.add(m[1]); }
  else if (Array.isArray(v)) v.forEach((x) => refs(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => refs(x, out));
  return out;
};
let jobs, bad = 0;
try { jobs = prepare(config); } catch (e) { console.error("config.js: " + e.message); process.exit(1); }
if (!Object.keys(jobs).length) console.log("No jobs are enabled yet. Set enabled: true on a job in config.js.");
const live = (process.env.LIVE_JOBS || "").split(",").map((s) => s.trim());
for (const [name, j] of Object.entries(jobs)) {
  const need = new Set([...(NEEDS[j.recipe] || ["NOTION_TOKEN"]), ...refs(j.options)]);
  if (j.mod.handle) need.add("SETUP_KEY");
  const missing = [...need].filter((k) => !process.env[k]);
  const sched = j.every ? `every ${j.every}` : j.at ? `at ${[].concat(j.at).join(", ")}${j.days ? " on " + j.days.join(", ") : ""}` : j.mod.handle ? "on request" : "NO SCHEDULE";
  const mode = j.live || live.includes(name) || live.includes("all") ? "live" : "preview";
  console.log(`${missing.length ? "MISSING" : "ok     "} ${name} (${j.recipe}, ${sched}, ${mode})${missing.length ? ": set " + missing.join(", ") : ""}`);
  if (missing.length || sched === "NO SCHEDULE") bad++;
}
if (!process.env.SETUP_KEY) console.log("note: SETUP_KEY is not set, so /status, /log and /run are closed");
process.exitCode = bad ? 1 : 0;
