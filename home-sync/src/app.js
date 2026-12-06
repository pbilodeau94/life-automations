// home-sync: personal Notion and Todoist jobs, on a Cloudflare Worker or as a scheduled task.
// One cron (every 5 minutes) runs whichever jobs are due at the times in config.js.
// Jobs not listed in LIVE_JOBS run in preview: they read everything and log what
// they would write, but write nothing. Start in preview, read the logs, then go live.
//
// Bindings: KV STATE; secrets NOTION_TOKEN, TODOIST_TOKEN, SETUP_KEY, INTERVIEW_TOKEN,
// GITHUB_GIST_TOKEN (chart jobs), CT_USERNAME and CT_PASSWORD (CellarTracker jobs);
// text vars LIVE_JOBS (comma list, or "all"), SYNC_ENABLED ("1" to run on schedule).
//
// Routes (all need ?key=SETUP_KEY):
//   /status            last runs of every job
//   /log?job=NAME      last runs of one job, full text
//   /run?job=NAME      run one job now (add &dry=1 to force preview, &force=1 to skip a date gate)
//
// Evening interview (needs the INTERVIEW_TOKEN secret instead, as ?token= or Bearer header;
// writes only when LIVE_JOBS lists "evening-interview", else answers in preview):
//   GET /interview/question, POST /interview  (see jobs/evening_interview.js)
import { Log, Notion, nyNow, nyStamp } from "./lib.js";
import { SCHEDULE, FEATURES } from "./config.js";
import * as pantry from "./jobs/pantry.js";
import * as shopping from "./jobs/shopping.js";
import * as tripDining from "./jobs/trip_dining.js";
import * as journalAutotitle from "./jobs/journal_autotitle.js";
import * as letterboxd from "./jobs/letterboxd.js";
import * as interview from "./jobs/evening_interview.js";
import * as yearlyGoals from "./jobs/yearly_goals.js";
import * as weeklyDigest from "./jobs/weekly_digest.js";
import * as mediaCharts from "./jobs/media_charts.js";
import * as mealPlan from "./jobs/meal_plan.js";
import * as wineCellar from "./jobs/wine_cellar.js";
import * as wineQuarter from "./jobs/wine_quarter.js";
import * as wineCharts from "./jobs/wine_charts.js";
import * as wineWatch from "./jobs/wine_watch.js";
import * as whiskyWatch from "./jobs/whisky_watch.js";

const MODULES = {
  "journal-autotitle": journalAutotitle,
  "letterboxd": letterboxd,
  "pantry-categorizer": pantry,
  "shopping": shopping,
  "trip-dining": tripDining,
  "yearly-goals": yearlyGoals,
  "weekly-digest": weeklyDigest,
  "media-charts": mediaCharts,
  "meal-plan": mealPlan,
  "wine-cellar": wineCellar,
  "wine-quarter": wineQuarter,
  "wine-charts": wineCharts,
  "wine-watch": wineWatch,
  "whisky-watch": whiskyWatch,
};
export const enabled = (name) => FEATURES[name] !== false;
// Only features turned on in config.js FEATURES exist here. A job runs on the cron when
// SCHEDULE gives it times; /run works for any turned-on job.
export const JOBS = Object.fromEntries(Object.entries(MODULES).filter(([name]) => enabled(name)).map(([name, mod]) => [name, { mod, ...(SCHEDULE[name] || { times: [] }) }]));

const KEEP_RUNS = 20;
const MAX_LINES = 400;

function isLive(env, name) {
  const v = (env.LIVE_JOBS || "").split(",").map((s) => s.trim()).filter(Boolean);
  return v.includes("all") || v.includes(name);
}

export async function runJob(env, name, { forceDry = false, force = false } = {}) {
  const job = JOBS[name];
  if (!job) throw new Error(`no job ${name}`);
  const dryRun = forceDry || !isLive(env, name);
  const log = new Log(name);
  const say = (m) => log.log(m);
  const started = Date.now();
  say(`=== ${nyStamp()} ${name}${dryRun ? " (preview, no writes)" : ""} ===`);
  let rc;
  const nc = new Notion(env.NOTION_TOKEN, { dryRun, log: say });
  try {
    rc = (await job.mod.run({ env, nc, log: say, dryRun, force })) ?? 0;
  } catch (e) {
    say(`ERROR: ${e.stack || e.message}`);
    rc = 1;
  }
  say(`=== done ${nyStamp()} rc=${rc} notion_requests=${nc.requestCount} ${Math.round((Date.now() - started) / 1000)}s ===`);
  // Also to Workers Logs (Observability), so runs can be read in the dashboard without the key.
  console.log(log.lines.join("\n"));
  const entry = { at: new Date().toISOString(), rc, dry: dryRun, lines: log.lines.slice(0, MAX_LINES) };
  if (log.lines.length > MAX_LINES) entry.lines.push(`... ${log.lines.length - MAX_LINES} more lines cut`);
  const key = `log:${name}`;
  const runs = (await env.STATE.get(key, "json")) || [];
  runs.unshift(entry);
  await env.STATE.put(key, JSON.stringify(runs.slice(0, KEEP_RUNS)));
  return entry;
}

/** Jobs due in the 5-minute window that contains `date` (local time). */
export function dueJobs(date) {
  const now = nyNow(date);
  const slot = Math.floor(now.minute / 5) * 5;
  const out = [];
  for (const [name, job] of Object.entries(JOBS)) {
    if (job.days && !job.days.includes(now.weekday)) continue;
    if (job.times.some(([h, m]) => h === now.hour && m >= slot && m < slot + 5)) out.push(name);
  }
  return out;
}

export async function scheduled(event, env) {
  if (env.SYNC_ENABLED !== "1") return;
  const when = new Date(event.scheduledTime);
  for (const name of dueJobs(when)) {
    // a 5-minute slot fires once; guard against a retried cron firing twice
    const mark = `ran:${name}:${nyStamp(when).slice(0, 15)}`;
    if (await env.STATE.get(mark)) continue;
    await env.STATE.put(mark, "1", { expirationTtl: 3600 });
    await runJob(env, name);
  }
}

function authed(url, env) {
  return env.SETUP_KEY && url.searchParams.get("key") === env.SETUP_KEY;
}

function interviewAuthed(request, url, env) {
  const t = url.searchParams.get("token") || (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  return !!env.INTERVIEW_TOKEN && t === env.INTERVIEW_TOKEN;
}

async function interviewHandler(request, url, env) {
  if (!interviewAuthed(request, url, env)) {
    // Shown on the watch, so say what to do. JSON for the question route so the Shortcut can display it.
    const msg = "Token not accepted. Rebuild the Shortcut with the current INTERVIEW_TOKEN.";
    if (url.pathname === "/interview/question") return Response.json({ id: -1, question: msg, error: "bad_token" });
    return new Response(msg, { status: 401, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  if (url.pathname === "/interview/question") return Response.json(await interview.currentQuestion(env));
  if (url.pathname !== "/interview" || request.method !== "POST") return new Response("not found", { status: 404 });
  let raw;
  try { raw = await request.json(); } catch { return new Response("Could not read the answers.", { status: 400 }); }
  const name = "evening-interview";
  const dryRun = url.searchParams.get("dry") === "1" || !isLive(env, name);
  const log = new Log(name);
  const say = (m) => log.log(m);
  say(`=== ${nyStamp()} ${name}${dryRun ? " (preview, no writes)" : ""} ===`);
  const nc = new Notion(env.NOTION_TOKEN, { dryRun, log: say });
  let reply, rc = 0;
  try {
    ({ reply } = await interview.submit({ env, nc, log: say, dryRun, raw }));
  } catch (e) {
    say(`ERROR: ${e.message}`);
    rc = 1;
    reply = "Not saved: " + e.message.slice(0, 120);
  }
  say(`=== done rc=${rc} notion_requests=${nc.requestCount} ===`);
  console.log(log.lines.join("\n"));
  const runs = (await env.STATE.get(`log:${name}`, "json")) || [];
  runs.unshift({ at: new Date().toISOString(), rc, dry: dryRun, lines: log.lines.slice(0, MAX_LINES) });
  await env.STATE.put(`log:${name}`, JSON.stringify(runs.slice(0, KEEP_RUNS)));
  return new Response(reply, { status: rc ? 500 : 200, headers: { "content-type": "text/plain; charset=utf-8" } });
}

async function fetchHandler(request, env) {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/interview")) return enabled("evening-interview") ? interviewHandler(request, url, env) : new Response("not found", { status: 404 });
  if (!authed(url, env)) return new Response("not found", { status: 404 });
  if (url.pathname === "/status") {
    const out = {};
    for (const name of Object.keys(JOBS)) {
      const runs = (await env.STATE.get(`log:${name}`, "json")) || [];
      out[name] = {
        mode: isLive(env, name) ? "live" : "preview",
        last: runs.slice(0, 5).map((r) => ({ at: r.at, rc: r.rc, dry: r.dry, summary: r.lines.filter((l) => !l.includes("DRY RUN")).slice(-4) })),
      };
    }
    return Response.json({ enabled: env.SYNC_ENABLED === "1", jobs: out });
  }
  if (url.pathname === "/log") {
    const runs = (await env.STATE.get(`log:${url.searchParams.get("job")}`, "json")) || [];
    const n = +(url.searchParams.get("n") || 3);
    return new Response(runs.slice(0, n).map((r) => r.lines.join("\n")).join("\n\n"), { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  if (url.pathname === "/run") {
    const name = url.searchParams.get("job");
    if (!JOBS[name]) return new Response(`unknown job; one of: ${Object.keys(JOBS).join(", ")}`, { status: 400 });
    const entry = await runJob(env, name, { forceDry: url.searchParams.get("dry") === "1", force: url.searchParams.get("force") === "1" });
    return new Response(entry.lines.join("\n"), { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  return new Response("not found", { status: 404 });
}

export default {
  fetch: fetchHandler,
  scheduled: (event, env, ctx) => ctx.waitUntil(scheduled(event, env)),
};
