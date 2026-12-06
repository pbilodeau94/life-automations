#!/usr/bin/env node
// Run home-sync without Cloudflare: as a scheduled task on any machine.
//
//   node runner/run.js due                 run every job whose time came up since the last
//                                          "due" run (so any interval works: 5 min, hourly, daily)
//   node runner/run.js <job> [--force]     run one job now
//   node runner/run.js all                 run every job once
//   node runner/run.js serve [port]        serve the evening interview (and /status) over HTTP
//   node runner/run.js list                list the jobs
//
// Settings: src/config.js, as on Cloudflare. Secrets and switches come from the environment
// or a .env file next to package.json (NOTION_TOKEN, TODOIST_TOKEN, LIVE_JOBS, ...).
// State (what Cloudflare keeps in KV) goes to STATE_FILE, default .state/home-sync.json.
// Jobs not in LIVE_JOBS run in preview, exactly as on Cloudflare.
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { FileKV, loadDotEnv } from "./file-kv.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
loadDotEnv(join(root, ".env"));
const worker = await import("../src/app.js");
const env = { ...process.env, SYNC_ENABLED: process.env.SYNC_ENABLED ?? "1", STATE: new FileKV(process.env.STATE_FILE || join(root, ".state/home-sync.json")) };
const [cmd = "due", arg] = process.argv.slice(2);
const force = process.argv.includes("--force");
let rc = 0;

const show = (entry) => { if (entry.rc) rc = 1; }; // runJob already prints its log
if (cmd === "list") console.log(Object.keys(worker.JOBS).join("\n"));
else if (cmd === "due") {
  // Every 5-minute slot since the last "due" run (at most 24 h back; first run: this slot only).
  const now = Date.now(), slot = 5 * 60e3;
  const last = +((await env.STATE.get("runner:last_due")) || now - slot);
  const due = new Set();
  for (let t = Math.max(last + slot, now - 864e5); t <= now; t += slot) for (const n of worker.dueJobs(new Date(t))) due.add(n);
  for (const n of worker.dueJobs(new Date(now))) due.add(n);
  await env.STATE.put("runner:last_due", String(Math.floor(now / slot) * slot));
  if (!due.size) console.log("nothing due");
  for (const name of due) show(await worker.runJob(env, name, { force }));
} else if (cmd === "all") {
  for (const name of Object.keys(worker.JOBS)) show(await worker.runJob(env, name, { force }));
} else if (cmd === "serve") {
  const port = +(arg || process.env.PORT || 8787);
  createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
    const out = await worker.default.fetch(request, env);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  }).listen(port, () => console.log(`home-sync listening on http://localhost:${port}`));
} else if (worker.JOBS[cmd]) show(await worker.runJob(env, cmd, { force }));
else { console.error(`unknown command or job "${cmd}". Jobs: ${Object.keys(worker.JOBS).join(", ")}`); rc = 2; }
if (cmd !== "serve") process.exitCode = rc;
