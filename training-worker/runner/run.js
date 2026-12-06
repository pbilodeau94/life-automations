#!/usr/bin/env node
// Run the training worker without Cloudflare: as a scheduled task on any machine.
//
//   node runner/run.js sync                   sync Notion, Todoist and Intervals.icu now
//   node runner/run.js plan [--dry] [--force] add next week's sessions (planner)
//   node runner/run.js progress [--dry]       Hevy progression for the newest logged lift
//   node runner/run.js tick                   sync, plus progression, plus the planner if it
//                                             is Sunday evening or later and next week is not
//                                             planned yet. Schedule this one (e.g. every 15 min).
//   node runner/run.js serve [port]           serve the HTTP routes (Strava webhook, /status, ...)
//
// Settings: src/config.js. Secrets come from the environment or a .env file next to
// package.json. State goes to STATE_FILE (default .state/training.json).
// Without the Strava webhook, sessions are still checked off from Intervals.icu activities
// and Hevy workouts on each sync.
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { FileKV, loadDotEnv } from "./file-kv.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
loadDotEnv(join(root, ".env"));
const app = await import("../src/app.js");
const { FEATURES } = await import("../src/config.js");
const on = (f) => FEATURES[f] !== false;
const env = { ...process.env, SYNC_ENABLED: process.env.SYNC_ENABLED ?? "1", STATE: new FileKV(process.env.STATE_FILE || join(root, ".state/training.json")) };
const [cmd = "tick", arg] = process.argv.slice(2);
const dry = process.argv.includes("--dry"), force = process.argv.includes("--force");
const print = (lines) => console.log(lines.length ? lines.join("\n") : "nothing new");

async function plan(why) {
  const lines = await app.planWeek(env, { dry, force });
  await app.appendLog(env, dry ? "plan (preview)" : why, lines);
  print(lines);
}
async function progress(why) {
  const lines = await app.progressLifts(env, { dry });
  await app.appendLog(env, dry ? "progress (preview)" : why, lines);
  print(lines);
}

if (cmd === "sync") print(await app.runOnce(env, "runner"));
else if (cmd === "plan" && !on("planner")) console.log("planner is off in config FEATURES");
else if (cmd === "progress" && !on("progression")) console.log("progression is off in config FEATURES");
else if (cmd === "plan") await plan("plan (runner)");
else if (cmd === "progress") await progress("progress (runner)");
else if (cmd === "tick") {
  print(await app.runOnce(env, "runner"));
  if (on("progression") && env.HEVY_API_KEY) await progress("progress (runner)");
  const now = new Date(), day = now.getUTCDay();
  // The planner's own marker stops it from planning a week twice, so running it on every
  // tick from Sunday 22:00 UTC (the Cloudflare cron time) through Sunday night is safe.
  if (on("planner") && day === 0 && now.getUTCHours() >= 22) await plan("plan (runner)");
} else if (cmd === "serve") {
  const port = +(arg || process.env.PORT || 8788);
  const ctx = { waitUntil: (p) => p.catch((e) => console.error(e)) };
  createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
    const out = await app.default.fetch(request, env, ctx);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  }).listen(port, () => console.log(`training-worker listening on http://localhost:${port}`));
} else { console.error(`unknown command "${cmd}" (sync, plan, progress, tick, serve)`); process.exitCode = 2; }
