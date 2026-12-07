#!/usr/bin/env node
// Run the kit without Cloudflare: as a scheduled task on any computer or server (cron,
// launchd, Windows Task Scheduler, a GitHub Actions schedule, a Claude scheduled task).
//
//   node runtime/node.js due            run every job whose time came up since the last "due"
//                                       (so calling it every 5 minutes, hourly or daily all work)
//   node runtime/node.js run <job> [--force] [--dry]   run one job now
//   node runtime/node.js all [--dry]    run every scheduled job once
//   node runtime/node.js list           list the jobs and their schedules
//   node runtime/node.js serve [port]   HTTP routes (capture, Strava webhook, /status) on localhost
//
// Secrets come from the environment or a .env file in the kit folder. State (what Cloudflare
// keeps in KV) goes to STATE_FILE, default .state/state.json. Jobs that are not live run in
// preview, exactly as on Cloudflare.
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { FileKV, loadDotEnv } from "./file-kv.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
loadDotEnv(join(root, ".env"));
const { prepare, dueJobs, runJob, fetchHandler } = await import("../src/core/engine.js");
const config = (await import(process.env.CONFIG ? join(process.cwd(), process.env.CONFIG) : "../config.js")).default;
const jobs = prepare(config);
const env = { ...process.env, STATE: new FileKV(process.env.STATE_FILE || join(root, ".state/state.json")) };
const args = process.argv.slice(2), flags = new Set(args.filter((a) => a.startsWith("--")));
const [cmd = "due", arg] = args.filter((a) => !a.startsWith("--"));
const opts = { force: flags.has("--force"), forceDry: flags.has("--dry") };
let rc = 0;
const show = (e) => { if (e.rc) rc = 1; };

if (cmd === "list") {
  for (const [n, j] of Object.entries(jobs)) console.log(`${n.padEnd(22)} ${j.recipe.padEnd(18)} ${j.every ? "every " + j.every : j.at ? "at " + [].concat(j.at).join(",") + (j.days ? " " + j.days.join(",") : "") : "on request"}${j.live ? "  LIVE" : ""}`);
} else if (cmd === "due") {
  if (env.SYNC_ENABLED === "0") console.log("paused (SYNC_ENABLED=0)");
  else {
    const now = Date.now(), slot = 5 * 60e3;
    const last = +((await env.STATE.get("runner:last_due")) || now - slot);
    const due = new Set();
    for (let t = Math.max(last + slot, now - 864e5); t <= now; t += slot) for (const n of dueJobs(jobs, new Date(t))) due.add(n);
    for (const n of dueJobs(jobs, new Date(now))) due.add(n);
    await env.STATE.put("runner:last_due", String(Math.floor(now / slot) * slot));
    if (!due.size) console.log("nothing due");
    for (const n of due) show(await runJob(env, jobs[n], opts));
  }
} else if (cmd === "all") {
  for (const j of Object.values(jobs)) if (j.mod.run && (j.at || j.every)) show(await runJob(env, j, opts));
} else if (cmd === "run") {
  if (!jobs[arg] || !jobs[arg].mod.run) { console.error(`no job "${arg}". Jobs: ${Object.keys(jobs).join(", ")}`); rc = 2; }
  else show(await runJob(env, jobs[arg], opts));
} else if (cmd === "serve") {
  const port = +(arg || process.env.PORT || 8787);
  createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
    const pending = [];
    const out = await fetchHandler(request, env, jobs, { waitUntil: (p) => pending.push(p) });
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
    await Promise.allSettled(pending);
  }).listen(port, () => console.log(`listening on http://localhost:${port}`));
} else { console.error(`unknown command "${cmd}" (due, run <job>, all, list, serve)`); rc = 2; }
if (cmd !== "serve") process.exitCode = rc;
