// The engine: turns config.jobs into scheduled runs and HTTP routes, the same way on
// Cloudflare (runtime/cloudflare.js) and as a scheduled task (runtime/node.js).
//
// A job is { name, recipe, options, at | every, days, live }. The recipe is a module in
// src/recipes (or src/extras) exporting run(ctx, options) and/or handle(request, ctx, options).
// Jobs run in PREVIEW unless live: true (or listed in the LIVE_JOBS variable): they read
// everything and log what they would write, but write nothing.
import { Log, Notion, Todoist, localNow, localStamp, setTimezone } from "./lib.js";
import { RECIPES } from "../recipes/index.js";

const KEEP_RUNS = 20, MAX_LINES = 400, SLOT_MIN = 5;
const DAY = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

export function prepare(config) {
  setTimezone(config.timezone);
  const jobs = {};
  for (const j of config.jobs || []) {
    if (j.enabled === false) continue;
    if (!j.name || !/^[a-z0-9-]+$/.test(j.name)) throw new Error(`job name "${j.name}" must be lowercase letters, digits and dashes`);
    if (jobs[j.name]) throw new Error(`two jobs are named ${j.name}`);
    const recipe = RECIPES[j.recipe];
    if (!recipe) throw new Error(`job ${j.name}: no recipe "${j.recipe}" (have: ${Object.keys(RECIPES).join(", ")})`);
    jobs[j.name] = { ...j, mod: recipe, options: j.options || {} };
  }
  return jobs;
}

/** Option strings like "env:READING_DB" are read from the environment at run time, so a
 *  public config.js can hold names instead of ids. "${NAME}" inside a string works too. */
export function resolve(v, env) {
  if (typeof v === "string") {
    if (v.startsWith("env:")) { const k = v.slice(4); if (env[k] === undefined) throw new Error(`variable ${k} is not set`); return env[k]; }
    return v.replace(/\$\{([A-Z0-9_]+)\}/g, (_, k) => { if (env[k] === undefined) throw new Error(`variable ${k} is not set`); return env[k]; });
  }
  if (Array.isArray(v)) return v.map((x) => resolve(x, env));
  if (v && typeof v === "object" && !(v instanceof RegExp)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x, env)]));
  return v;
}

const isLive = (env, job) => job.live === true || (env.LIVE_JOBS || "").split(",").map((s) => s.trim()).some((n) => n === "all" || n === job.name);
const parseEvery = (s) => { const m = /^(\d+)\s*(m|h)$/.exec(String(s || "")); return m ? +m[1] * (m[2] === "h" ? 60 : 1) : null; };

/** Is the job due in the 5-minute slot that contains `date` (local time)? */
export function isDue(job, date) {
  if (!job.mod.run || (!job.at && !job.every)) return false;
  const n = localNow(date);
  if (job.days && !job.days.map((d) => DAY[String(d).slice(0, 3).toLowerCase()]).includes(n.weekday)) return false;
  const minute = n.hour * 60 + n.minute, slot = minute - (minute % SLOT_MIN);
  const every = parseEvery(job.every);
  if (every) return slot % every < SLOT_MIN;
  return [].concat(job.at).some((t) => { const [h, m] = String(t).split(":").map(Number); const at = h * 60 + (m || 0); return at >= slot && at < slot + SLOT_MIN; });
}
export const dueJobs = (jobs, date) => Object.values(jobs).filter((j) => isDue(j, date)).map((j) => j.name);

/** Everything a recipe gets. State is namespaced per job. */
function context(env, job, { dryRun, force, log }) {
  const ns = `job:${job.name}:`;
  return {
    env, dryRun, force, log, job: job.name,
    notion: env.NOTION_TOKEN ? new Notion(env.NOTION_TOKEN, { dryRun, log }) : null,
    todoist: env.TODOIST_TOKEN ? new Todoist(env.TODOIST_TOKEN, { dryRun, log }) : null,
    state: {
      get: async (k, fallback = null) => { const v = await env.STATE.get(ns + k, "json"); return v ?? fallback; },
      // In preview, state is kept for an hour only, so a preview never changes what a live run sees later.
      put: async (k, v) => (dryRun ? env.STATE.put(`preview:${ns}${k}`, JSON.stringify(v), { expirationTtl: 3600 }) : env.STATE.put(ns + k, JSON.stringify(v))),
    },
  };
}

async function saveRun(env, name, entry) {
  const key = `log:${name}`;
  const runs = (await env.STATE.get(key, "json")) || [];
  runs.unshift(entry);
  await env.STATE.put(key, JSON.stringify(runs.slice(0, KEEP_RUNS)));
}

export async function runJob(env, job, { forceDry = false, force = false, quiet = false } = {}) {
  const dryRun = forceDry || !isLive(env, job);
  const log = new Log(job.name), say = (m) => log.log(m), started = Date.now();
  say(`=== ${localStamp()} ${job.name} (${job.recipe})${dryRun ? " PREVIEW, no writes" : ""} ===`);
  let rc = 0;
  const ctx = context(env, job, { dryRun, force, log: say });
  try { rc = (await job.mod.run(ctx, resolve(job.options, env))) ?? 0; }
  catch (e) { say(`ERROR: ${e.message}`); rc = 1; }
  say(`=== done rc=${rc} notion_requests=${ctx.notion ? ctx.notion.requestCount : 0} ${Math.round((Date.now() - started) / 1000)}s ===`);
  if (!quiet) console.log(log.lines.join("\n"));
  const entry = { at: new Date().toISOString(), rc, dry: dryRun, lines: log.lines.slice(0, MAX_LINES) };
  await saveRun(env, job.name, entry);
  return entry;
}

/** One cron tick (Cloudflare calls this every 5 minutes). */
export async function tick(env, jobs, date) {
  if (env.SYNC_ENABLED === "0") return [];
  const ran = [];
  for (const name of dueJobs(jobs, date)) {
    const mark = `ran:${name}:${localStamp(date).slice(0, 15)}`; // a retried cron must not run a slot twice
    if (await env.STATE.get(mark)) continue;
    await env.STATE.put(mark, "1", { expirationTtl: 3600 });
    ran.push(await runJob(env, jobs[name]));
  }
  return ran;
}

function same(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
const text = (s, status = 200) => new Response(s, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

/** HTTP: /status, /log, /run (need ?key=SETUP_KEY), and /<job>/... for recipes with handle(). */
export async function fetchHandler(request, env, jobs, ctxCf) {
  const url = new URL(request.url);
  const [, first] = url.pathname.split("/");
  const job = jobs[first];
  if (job && job.mod.handle) {
    const dryRun = url.searchParams.get("dry") === "1" || !isLive(env, job);
    const log = new Log(job.name);
    const ctx = { ...context(env, job, { dryRun, force: false, log: (m) => log.log(m) }), waitUntil: (p) => (ctxCf && ctxCf.waitUntil ? ctxCf.waitUntil(p) : p), url,
      authed: same(url.searchParams.get("key") || "", env.SETUP_KEY || ""), setupKey: env.SETUP_KEY };
    let res;
    try { res = await job.mod.handle(request, ctx, resolve(job.options, env)); }
    catch (e) { log.log(`ERROR: ${e.message}`); res = text("Error: " + e.message.slice(0, 200), 500); }
    if (log.lines.length) { console.log(log.lines.join("\n")); await saveRun(env, job.name, { at: new Date().toISOString(), rc: res.status >= 400 ? 1 : 0, dry: dryRun, lines: log.lines }); }
    return res;
  }
  if (!same(url.searchParams.get("key") || "", env.SETUP_KEY || "")) return text("not found", 404);
  if (url.pathname === "/status") {
    const out = {};
    for (const [name, j] of Object.entries(jobs)) {
      const runs = (await env.STATE.get(`log:${name}`, "json")) || [];
      out[name] = { recipe: j.recipe, mode: isLive(env, j) ? "live" : "preview", schedule: j.every ? `every ${j.every}` : j.at ? `at ${[].concat(j.at).join(", ")}${j.days ? " on " + j.days.join(", ") : ""}` : "on request",
        last: runs.slice(0, 3).map((r) => ({ at: r.at, rc: r.rc, dry: r.dry, summary: r.lines.slice(-3, -1) })) };
    }
    return Response.json({ enabled: env.SYNC_ENABLED !== "0", jobs: out });
  }
  if (url.pathname === "/log") {
    const runs = (await env.STATE.get(`log:${url.searchParams.get("job")}`, "json")) || [];
    return text(runs.slice(0, +(url.searchParams.get("n") || 3)).map((r) => r.lines.join("\n")).join("\n\n"));
  }
  if (url.pathname === "/run") {
    const j = jobs[url.searchParams.get("job")];
    if (!j || !j.mod.run) return text(`unknown job; one of: ${Object.keys(jobs).filter((n) => jobs[n].mod.run).join(", ")}`, 400);
    const entry = await runJob(env, j, { forceDry: url.searchParams.get("dry") === "1", force: url.searchParams.get("force") === "1" });
    return text(entry.lines.join("\n"));
  }
  return text("not found", 404);
}
