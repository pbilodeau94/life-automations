// training-worker: training sync, on a Cloudflare Worker or as a scheduled task
// (runner/run.js). A Notion "Training Schedule" database is the master; it is mirrored
// to Todoist (one task per row) and Intervals.icu (one planned event per ride).
// Your settings are in config.js.
//
// Triggers
//   cron every 15 min      full sync
//   POST /strava           Strava upload (rides, and Hevy lifts, which Hevy posts to Strava):
//                          remembered as a logged session, then a full sync, which marks the
//                          matching row Done and closes its task
//   POST /hevy             Hevy webhook (Authorization = HEVY_WEBHOOK_TOKEN): full sync
//   /auth /callback /subscribe /status ?key=SETUP_KEY   Strava setup and status
//   /run?key=SETUP_KEY     run the sync now and show its log
//   PLAN_CRON              add next week's default sessions to Notion (/plan?key=..&dry=1 to preview)
//   PROGRESS_CRON          Hevy routine progression after a logged lift (/progress?key=..&dry=1)
//
// The sync only runs when SYNC_ENABLED = "1" and NOTION_TOKEN is set. Until then a Strava
// upload ticks off the day's "Ride"/"Easy spin" task by name.
// KV (STATE): tokens, athlete_id, log (Strava); ledger, lock, rerun, sync_log, strava_recent (sync);
// planned:<monday> (planner); hevy_done (progression).
// Each run reads everything in a few list calls to stay under the Workers subrequest limit,
// and creating is idempotent (a task carrying the row's link, or an Intervals event with the
// row's external_id, is adopted instead of duplicated).
import {
  TZ, NOTION_DB, TODOIST_PROJECT, LOOKBACK_DAYS, PROGRAM_LINK, RIDE_LOG_LINK, RIDE_APP, HEVY_ROUTINES,
  STEP_LB, PAIR_STEP_LB, HOME_DUMBBELL_MAX_LB, NEVER_PROGRESS, PLAN_CRON, PROGRESS_CRON,
  WEEK, EASY_SWAP, FORM_FLOOR_PCT, RHR_RISE_BPM, FEATURES,
} from "./config.js";
const on = (f) => FEATURES[f] !== false;

const TD = "https://api.todoist.com/api/v1";
const UA = "training-worker/1.0";

const TYPE_PREFIX = { Lift: "Lift", Ride: "Ride", Run: "Run", Other: "Workout" };
const routineLink = (id, label) => `[${label}](https://hevy.com/routine/${id})`;
const RIDE_TYPES = new Set(["Ride", "VirtualRide", "GravelRide", "MountainBikeRide", "EBikeRide"]);

// ---------- time (config TZ) ----------
const PARTS = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
function localParts(ms) {
  const p = Object.fromEntries(PARTS.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}
const localOf = (iso) => localParts(Date.parse(iso)); // "YYYY-MM-DDTHH:MM:SS" local
const today = () => localParts(Date.now()).slice(0, 10);
const addDays = (d, n) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
function offsetFor(localStr) { // "-05:00" / "-04:00" for a local wall time
  const guess = Date.parse(localStr.slice(0, 19) + "Z");
  let off = (Date.parse(localParts(guess) + "Z") - guess) / 60000;
  off = (Date.parse(localParts(guess - off * 60000) + "Z") - (guess - off * 60000)) / 60000;
  const s = off < 0 ? "-" : "+", a = Math.abs(off);
  return `${s}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}
const rowDate = (when) => (when.includes("T") ? localOf(when).slice(0, 10) : when.slice(0, 10));

// ---------- http ----------
async function http(method, url, headers, body) {
  const h = { "User-Agent": UA, ...headers };
  if (body !== undefined) h["Content-Type"] = "application/json";
  const res = await fetch(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await res.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  return [res.status, data];
}

class Sync {
  constructor(env) {
    this.env = env;
    this.lines = [];
    this.notionH = { Authorization: `Bearer ${env.NOTION_TOKEN}`, "Notion-Version": "2022-06-28" };
    this.tdH = { Authorization: `Bearer ${env.TODOIST_TOKEN}` };
    this.ivH = on("intervals") && env.INTERVALS_API_KEY ? { Authorization: "Basic " + btoa(`API_KEY:${env.INTERVALS_API_KEY}`) } : null;
    this.athlete = env.INTERVALS_ATHLETE_ID || "0";
  }
  log(m) { this.lines.push(`${localParts(Date.now()).slice(0, 16).replace("T", " ")} ${m}`); }

  // ----- Notion -----
  async notionRows() {
    const body = { filter: { property: "When", date: { on_or_after: addDays(today(), -LOOKBACK_DAYS) } }, page_size: 100 };
    const out = [];
    for (;;) {
      const [code, res] = await http("POST", `https://api.notion.com/v1/databases/${NOTION_DB}/query`, this.notionH, body);
      if (code !== 200) throw new Error(`notion query HTTP ${code}: ${JSON.stringify(res).slice(0, 200)}`);
      out.push(...res.results);
      if (!res.has_more) return out;
      body.start_cursor = res.next_cursor;
    }
  }
  static ptext(p) { return ((p && (p.title || p.rich_text)) || []).map((i) => i.plain_text || "").join("").trim(); }
  static parse(page) {
    const p = page.properties, sel = (k) => (p[k] && p[k].select && p[k].select.name) || null;
    return {
      page_id: page.id, edited: page.last_edited_time,
      session: Sync.ptext(p.Session), when: (p.When && p.When.date && p.When.date.start) || null,
      type: sel("Type") || "Other", workout: sel("Workout"), minutes: p.Minutes ? p.Minutes.number : null,
      status: sel("Status") || "Planned", notes: Sync.ptext(p.Notes), location: sel("Location"),
      todoist_id: Sync.ptext(p["Todoist ID"]), intervals_id: Sync.ptext(p["Intervals ID"]),
    };
  }
  async notionUpdate(row, props) {
    props = { ...props, "Last synced": { date: { start: localParts(Date.now()) + offsetFor(localParts(Date.now())) } } };
    const [code, res] = await http("PATCH", `https://api.notion.com/v1/pages/${row.page_id}`, this.notionH, { properties: props });
    if (code !== 200) { this.log(`notion update failed for ${row.session}: HTTP ${code}`); return null; }
    return res.last_edited_time;
  }

  // ----- Todoist -----
  async loadTodoist() {
    this.tasks = new Map();
    let cursor = null;
    do {
      const [code, res] = await http("GET", `${TD}/tasks?project_id=${TODOIST_PROJECT}&limit=200${cursor ? `&cursor=${cursor}` : ""}`, this.tdH);
      if (code !== 200) throw new Error(`todoist tasks HTTP ${code}`);
      for (const t of res.results || []) this.tasks.set(String(t.id), t);
      cursor = res.next_cursor;
    } while (cursor);
    const until = new Date(), since = new Date(until - 14 * 86400e3);
    const iso = (d) => d.toISOString().slice(0, 19) + "Z";
    const [code, res] = await http("GET", `${TD}/tasks/completed/by_completion_date?since=${iso(since)}&until=${iso(until)}&project_id=${TODOIST_PROJECT}&limit=200`, this.tdH);
    if (code !== 200) throw new Error(`todoist completed HTTP ${code}`);
    this.completed = new Set((res.items || []).map((t) => String(t.id)));
  }
  tdGet(id) {
    if (!id) return null;
    const t = this.tasks.get(String(id));
    if (t) return t;
    return this.completed.has(String(id)) ? { id, checked: true } : null;
  }
  static dueFields(row) {
    const w = row.when;
    if (w.includes("T")) { const l = localOf(w); return [{ due_string: `${l.slice(0, 10)} ${l.slice(11, 16)}`, due_lang: "en" }, l.slice(0, 16)]; }
    return [{ due_string: w, due_lang: "en" }, w];
  }
  static dueKey(task) {
    const d = (task && task.due) || {};
    const raw = d.datetime || d.date;
    if (!raw) return null;
    if (!raw.includes("T")) return raw;
    if (/Z$|[+-]\d\d:\d\d$/.test(raw)) return localOf(raw).slice(0, 16);
    return raw.slice(0, 16); // floating time = local wall time
  }
  static taskBody(row) {
    const lines = [];
    const r = row.type === "Lift" && HEVY_ROUTINES[row.workout];
    if (r && r.gym) {
      const parts = [`Hevy routine: ${routineLink(r.gym, "gym")}`];
      if (r.home) parts.push(routineLink(r.home, "home"));
      if (PROGRAM_LINK) parts.push(`Program: ${PROGRAM_LINK}`);
      lines.push(parts.join(" · "));
    }
    if (row.intervals_id) {
      const parts = [`Intervals ride ID: ${row.intervals_id}`, "[Intervals.icu calendar](https://intervals.icu/calendar)"];
      if (RIDE_APP) parts.push(`Ride it in ${RIDE_APP}`);
      if (RIDE_LOG_LINK) parts.push(`After: [Ride log](${RIDE_LOG_LINK})`);
      lines.push(parts.join(" · "));
    }
    if (row.notes) lines.push(row.notes);
    lines.push(`Edit in [Training Schedule](https://app.notion.com/p/${row.page_id.replace(/-/g, "")}), not here.`);
    const body = { content: `${TYPE_PREFIX[row.type] || "Workout"} · ${row.session}`, description: lines.join("\n\n"), ...Sync.dueFields(row)[0] };
    if (row.minutes && row.when.includes("T")) Object.assign(body, { duration: Math.trunc(row.minutes), duration_unit: "minute" });
    return body;
  }
  async tdUpsert(row, task) {
    const body = Sync.taskBody(row);
    if (!task) {
      // A task already carrying this row's link (e.g. from an overlapping run) is adopted, not duplicated.
      const link = `app.notion.com/p/${row.page_id.replace(/-/g, "")})`;
      const twin = [...this.tasks.values()].find((t) => (t.description || "").includes(link));
      if (twin) { this.log(`todoist adopted ${twin.content}`); task = twin; }
    }
    if (!task) {
      const [code, res] = await http("POST", `${TD}/tasks`, this.tdH, { ...body, project_id: TODOIST_PROJECT });
      if (code !== 200) throw new Error(`todoist create HTTP ${code}`);
      this.tasks.set(String(res.id), res);
      this.log(`todoist created ${body.content} ${body.due_string}`);
      return res;
    }
    const curDur = (task.duration && task.duration.amount) || undefined;
    const changed = task.content !== body.content || (task.description || "") !== body.description ||
      Sync.dueKey(task) !== Sync.dueFields(row)[1] || !!(task.due && task.due.is_recurring) || (body.duration !== undefined && curDur !== body.duration);
    if (!changed) return task;
    const [code, res] = await http("POST", `${TD}/tasks/${task.id}`, this.tdH, body);
    if (code !== 200) throw new Error(`todoist update ${task.id} HTTP ${code}`);
    this.log(`todoist updated ${body.content} -> ${body.due_string}`);
    return res;
  }
  async tdClose(id) { await http("POST", `${TD}/tasks/${id}/close`, this.tdH); }
  async tdDelete(id) { await http("DELETE", `${TD}/tasks/${id}`, this.tdH); }

  // ----- Intervals -----
  get IV() { return `https://intervals.icu/api/v1/athlete/${this.athlete}/events`; }
  async loadIntervals() {
    this.events = new Map();
    if (!this.ivH) return;
    const [code, res] = await http("GET", `${this.IV}?oldest=${addDays(today(), -LOOKBACK_DAYS - 1)}&newest=${addDays(today(), 120)}`, this.ivH);
    if (code !== 200) throw new Error(`intervals events HTTP ${code}`);
    for (const e of res || []) this.events.set(String(e.id), e);
  }
  static ivLocal(row) { return row.when.includes("T") ? localOf(row.when) : `${row.when}T00:00:00`; }
  async ivUpsert(row) {
    if (!this.ivH) { this.log("intervals skipped: no INTERVALS_API_KEY"); return row.intervals_id; }
    const want = { start_date_local: Sync.ivLocal(row), name: row.session };
    if (row.minutes) want.moving_time = Math.trunc(row.minutes) * 60;
    let ev = row.intervals_id ? this.events.get(String(row.intervals_id)) : null;
    if (!ev) ev = [...this.events.values()].find((e) => e.external_id === `training-schedule-${row.page_id}`) || null;
    if (ev) {
      if ((ev.start_date_local || "").slice(0, 16) === want.start_date_local.slice(0, 16) && ev.name === want.name) return String(ev.id);
      const [code] = await http("PUT", `${this.IV}/${ev.id}`, this.ivH, want);
      if (code !== 200) throw new Error(`intervals update HTTP ${code}`);
      this.log(`intervals moved ${row.session} -> ${want.start_date_local}`);
      return String(ev.id);
    }
    if (row.intervals_id) this.log(`intervals event ${row.intervals_id} for ${row.session} is gone; recreating`);
    const body = {
      category: "WORKOUT", type: row.location !== "Outside" ? "VirtualRide" : "Ride", name: row.session,
      start_date_local: want.start_date_local, description: row.notes || "", external_id: `training-schedule-${row.page_id}`,
    };
    if (row.minutes) body.moving_time = want.moving_time;
    const [code, res] = await http("POST", this.IV, this.ivH, body);
    if (code !== 200 && code !== 201) throw new Error(`intervals create HTTP ${code}`);
    this.events.set(String(res.id), res);
    this.log(`intervals created ${row.session} ${body.start_date_local}`);
    return String(res.id);
  }
  async ivDelete(id) { if (this.ivH && id) await http("DELETE", `${this.IV}/${id}`, this.ivH); }

  // ----- logged sessions -----
  async loggedSessions() {
    const out = [], t = today(), oldest = addDays(t, -4);
    if (this.ivH) {
      const [code, res] = await http("GET", `https://intervals.icu/api/v1/athlete/${this.athlete}/activities?oldest=${oldest}&newest=${t}`, this.ivH);
      if (code === 200) {
        for (const a of res || []) if (RIDE_TYPES.has(a.type) && (a.moving_time || 0) >= 900 && !a.commute) out.push(["Ride", (a.start_date_local || "").slice(0, 10), a.name || "", `iv:${a.id}`]);
      } else this.log(`intervals activities HTTP ${code}`);
    }
    for (const a of JSON.parse((await this.env.STATE.get("strava_recent")) || "[]")) {
      if (a.day >= oldest) out.push([a.kind || "Ride", a.day, a.name, `strava:${a.id}`]);
    }
    if (on("hevyCheckoff") && this.env.HEVY_API_KEY) {
      const [code, res] = await http("GET", "https://api.hevyapp.com/v1/workouts?page=1&pageSize=10", { "api-key": this.env.HEVY_API_KEY });
      if (code === 200) {
        for (const w of res.workouts || []) {
          if (!w.start_time) continue;
          const d = localOf(w.start_time).slice(0, 10);
          if (d >= oldest) out.push(["Lift", d, w.title || "", `hevy:${w.id}`]);
        }
      } else this.log(`hevy workouts HTTP ${code}`);
    }
    return out;
  }
  static match(row, logged, used) {
    const d = rowDate(row.when), nxt = addDays(d, 1);
    for (const [kind, ld, label, lid] of logged) {
      if (used.has(lid) || kind !== row.type) continue;
      if (kind === "Lift") { if ((ld === d || ld === nxt) && row.workout && label.toLowerCase().includes(row.workout.toLowerCase())) return lid; }
      else if (ld === d) return lid;
    }
    return null;
  }

  // ----- main -----
  async run(state) {
    const rows = (await this.notionRows()).map(Sync.parse);
    await this.loadTodoist();
    await this.loadIntervals();
    const counts = { pushed: 0, pulled: 0, done: 0, skipped: 0, errors: 0 };
    let logged = [];
    try { logged = await this.loggedSessions(); } catch (e) { this.log(`logged sessions unavailable: ${e.message}`); }
    const used = new Set();
    for (const r of rows) if (r.status === "Done" && r.when) { const lid = Sync.match(r, logged, used); if (lid) used.add(lid); }
    rows.sort((a, b) => (b.when || "").localeCompare(a.when || ""));
    const t = today();
    for (const row of rows) {
      if (!row.when || !row.session) continue;
      const led = state[row.page_id] || {};
      const origTd = row.todoist_id, origIv = row.intervals_id;
      try {
        const task = this.tdGet(row.todoist_id);
        const notionChanged = row.edited !== led.notion_edited;
        if (row.status === "Done") {
          if (task && !task.checked) await this.tdClose(task.id);
          state[row.page_id] = { ...led, notion_edited: row.edited };
          continue;
        }
        if (row.status === "Skipped") {
          if (task && !task.checked) await this.tdDelete(task.id);
          if (row.type === "Ride" && row.intervals_id && led.intervals_live !== false) await this.ivDelete(row.intervals_id);
          state[row.page_id] = { ...led, notion_edited: row.edited, intervals_live: false };
          continue;
        }
        if (row.status === "Planned" && rowDate(row.when) <= t) {
          const lid = Sync.match(row, logged, used);
          if (lid) {
            used.add(lid);
            const ne = await this.notionUpdate(row, { Status: { select: { name: "Done" } } });
            if (task && !task.checked) await this.tdClose(task.id);
            this.log(`done (logged ${lid}): ${row.session} ${rowDate(row.when)}`);
            counts.done++;
            state[row.page_id] = { ...led, notion_edited: ne || row.edited };
            continue;
          }
        }
        if (task && task.checked) {
          const ne = await this.notionUpdate(row, { Status: { select: { name: "Done" } } });
          this.log(`done (checked in Todoist): ${row.session} ${rowDate(row.when)}`);
          counts.done++;
          state[row.page_id] = { ...led, notion_edited: ne || row.edited };
          continue;
        }
        if (row.todoist_id && !task && led.todoist_id === row.todoist_id && !notionChanged) {
          const ne = await this.notionUpdate(row, { Status: { select: { name: "Skipped" } } });
          if (row.type === "Ride" && row.intervals_id) await this.ivDelete(row.intervals_id);
          this.log(`skipped (deleted in Todoist): ${row.session} ${rowDate(row.when)}`);
          counts.skipped++;
          state[row.page_id] = { ...led, notion_edited: ne || row.edited, intervals_live: false };
          continue;
        }
        const tdDue = Sync.dueKey(task);
        if (task && !notionChanged && led.todoist_due && tdDue && tdDue !== led.todoist_due) {
          const start = tdDue.includes("T") ? `${tdDue}:00${offsetFor(tdDue + ":00")}` : tdDue;
          row.when = start;
          const ne = await this.notionUpdate(row, { When: { date: { start } } });
          this.log(`pulled move from Todoist: ${row.session} -> ${start}`);
          counts.pulled++;
          row.edited = ne || row.edited;
        }
        let ivId = row.intervals_id;
        if (row.type === "Ride") { ivId = await this.ivUpsert(row); row.intervals_id = ivId; }
        const fresh = await this.tdUpsert(row, task);
        const tid = String(fresh.id);
        const props = {};
        if (tid !== origTd) props["Todoist ID"] = { rich_text: [{ text: { content: tid } }] };
        if (row.type === "Ride" && ivId && ivId !== origIv) props["Intervals ID"] = { rich_text: [{ text: { content: ivId } }] };
        let ne = row.edited;
        if (Object.keys(props).length) ne = (await this.notionUpdate(row, props)) || row.edited;
        if (notionChanged) counts.pushed++;
        state[row.page_id] = { notion_edited: ne, todoist_id: tid, todoist_due: Sync.dueKey(fresh) || Sync.dueFields(row)[1], intervals_id: ivId, intervals_live: true };
      } catch (e) {
        counts.errors++;
        this.log(`ERROR ${row.session} ${row.when}: ${e.message}`);
      }
    }
    this.log("TRAINING SYNC ok: " + Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ") + `, ${rows.length} rows`);
    return counts;
  }
}

// ---------- sync runner ----------
const syncOn = (env) => env.SYNC_ENABLED === "1" && !!env.NOTION_TOKEN;
const LOCK_MS = 120e3;
export async function runOnce(env, why) {
  if (!syncOn(env)) return ["sync is off (needs SYNC_ENABLED=1 and NOTION_TOKEN)"];
  const lock = await env.STATE.get("lock");
  if (lock && Date.now() - Number(lock) < LOCK_MS) {
    await env.STATE.put("rerun", "1"); // the running sync goes round once more
    return ["another run in progress; it will pick this up"];
  }
  await env.STATE.put("lock", String(Date.now()));
  const all = [];
  try {
    for (let i = 0; i < 2; i++) {
      await env.STATE.delete("rerun");
      const state = JSON.parse((await env.STATE.get("ledger")) || "{}");
      const s = new Sync(env);
      try { await s.run(state); await env.STATE.put("ledger", JSON.stringify(state)); }
      catch (e) { s.log(`TRAINING SYNC FAILED (${why}): ${e.message}`); }
      all.push(...s.lines);
      if (!(await env.STATE.get("rerun"))) break;
    }
  } finally {
    await env.STATE.delete("lock");
  }
  const old = JSON.parse((await env.STATE.get("sync_log")) || "[]");
  await env.STATE.put("sync_log", JSON.stringify([...old, `-- ${why}`, ...all].slice(-200)));
  return all;
}

function same(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

// ---------- weekly planner (cron, no LLM) ----------
// Adds next week's sessions to Notion from the default WEEK in config.js. A session is left
// out when the week already has a row with that Workout (any status), or when a ride would
// land on a day that already has a ride. The 15-min sync then pushes the new rows to Todoist
// and Intervals.
const nextMonday = (d) => { const dow = (new Date(d + "T12:00:00Z").getUTCDay() + 6) % 7; return addDays(d, 7 - dow); };

// Intervals wellness: form below FORM_FLOOR_PCT of fitness, or 3-day resting HR RHR_RISE_BPM+ over the 28 days before.
async function recoveryFlag(env) {
  if (!on("intervals") || !env.INTERVALS_API_KEY) return { easy: false, why: "Intervals.icu off or no key" };
  const t = today();
  const [code, res] = await http("GET", `https://intervals.icu/api/v1/athlete/${env.INTERVALS_ATHLETE_ID || "0"}/wellness?oldest=${addDays(t, -31)}&newest=${t}`,
    { Authorization: "Basic " + btoa(`API_KEY:${env.INTERVALS_API_KEY}`) });
  if (code !== 200 || !Array.isArray(res)) return { easy: false, why: `wellness HTTP ${code}` };
  const days = res.filter((w) => w && w.id).sort((a, b) => a.id.localeCompare(b.id));
  const why = [];
  const last = [...days].reverse().find((w) => w.ctl != null && w.atl != null);
  if (last && last.ctl > 0) {
    const form = Math.round(((last.ctl - last.atl) / last.ctl) * 100);
    if (form < FORM_FLOOR_PCT) why.push(`form ${form}%`);
  }
  const hr = days.filter((w) => w.restingHR).map((w) => [w.id, w.restingHR]);
  const recent = hr.filter(([d]) => d > addDays(t, -3)).map((x) => x[1]);
  const base = hr.filter(([d]) => d <= addDays(t, -3)).map((x) => x[1]);
  if (recent.length && base.length >= 7) {
    const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
    const up = avg(recent) - avg(base);
    if (up >= RHR_RISE_BPM) why.push(`resting HR up ${up.toFixed(1)} bpm`);
  }
  return { easy: why.length > 0, why: why.join(", ") || "form and resting HR normal" };
}

export async function planWeek(env, { dry = false, force = false } = {}) {
  const out = [];
  const mon = nextMonday(today()), sunNext = addDays(mon, 7);
  if (!force && (await env.STATE.get(`planned:${mon}`))) return [`week of ${mon} already planned`];
  const H = { Authorization: `Bearer ${env.NOTION_TOKEN}`, "Notion-Version": "2022-06-28" };
  const body = { filter: { and: [{ property: "When", date: { on_or_after: mon } }, { property: "When", date: { before: sunNext } }] }, page_size: 100 };
  const [code, res] = await http("POST", `https://api.notion.com/v1/databases/${NOTION_DB}/query`, H, body);
  if (code !== 200) throw new Error(`notion query HTTP ${code}`);
  const rows = res.results.map(Sync.parse).filter((r) => r.when);
  const live = rows.filter((r) => r.status !== "Skipped");
  const rec = await recoveryFlag(env);
  out.push(`plan week of ${mon}: ${rows.length} rows already there; recovery: ${rec.why}`);
  for (const s of WEEK) {
    const date = addDays(mon, s.day);
    let sess = s;
    if (s.tempo && rec.easy) sess = { ...s, session: EASY_SWAP.session, workout: EASY_SWAP.workout, notes: `Tempo swapped to easy (${rec.why}).\n\n${EASY_SWAP.steps}` };
    if (rows.some((r) => r.workout === s.workout || (sess !== s && r.session === sess.session))) { out.push(`  keep: ${s.workout} already in the week`); continue; }
    if (sess.type === "Ride" && live.some((r) => r.type === "Ride" && rowDate(r.when) === date)) { out.push(`  skip: ${sess.session} ${date}, that day already has a ride`); continue; }
    const local = `${date}T${sess.time}:00`;
    const props = {
      Session: { title: [{ text: { content: sess.session } }] },
      When: { date: { start: local + offsetFor(local) } },
      Type: { select: { name: sess.type } }, Workout: { select: { name: sess.workout } },
      Minutes: { number: sess.minutes }, Location: { select: { name: sess.location } },
      Status: { select: { name: "Planned" } },
    };
    if (sess.notes) props.Notes = { rich_text: [{ text: { content: sess.notes } }] };
    if (!dry) {
      const [c] = await http("POST", "https://api.notion.com/v1/pages", H, { parent: { database_id: NOTION_DB }, properties: props });
      if (c !== 200) { out.push(`  ERROR adding ${sess.session} ${date}: HTTP ${c}`); continue; }
    }
    if (sess.type === "Ride") live.push({ type: "Ride", when: local });
    rows.push({ workout: sess.workout, session: sess.session });
    out.push(`  ${dry ? "would add" : "added"}: ${sess.session} ${date} ${sess.time}`);
  }
  if (!dry && !out.some((l) => l.includes("ERROR"))) await env.STATE.put(`planned:${mon}`, today());
  return out;
}

// ---------- Hevy routine progression (no LLM) ----------
// After a logged lift, both the gym and home routine for that day get updated by double
// progression. Only loads, rep targets and notes change; exercises are never added, removed or
// swapped. Up when every working set hits the top of the rep range. Exercises matching
// NEVER_PROGRESS in config.js never go up.
const KG = 0.45359237;
const ROUTINES = Object.fromEntries(Object.entries(HEVY_ROUTINES).map(([k, r]) => [k, [r.gym, r.home].filter(Boolean)]));
const HOME_IDS = new Set(Object.values(HEVY_ROUTINES).map((r) => r.home).filter(Boolean));
const HOLD = (title) => !!NEVER_PROGRESS && NEVER_PROGRESS.test(title);
const SINGLE_DB = /goblet|single[- ]arm|one[- ]arm|1[- ]arm|single[- ]leg/i; // one dumbbell: STEP_LB, not PAIR_STEP_LB
const lbOf = (kg) => Math.round(kg / KG);

function decide(ex) {
  const title = ex.title || "";
  const work = (ex.sets || []).filter((s) => s.type === "normal" && s.weight_kg > 0 && s.reps);
  if (!work.length) return null; // bodyweight, timed or unlogged
  const load = Math.max(...work.map((s) => lbOf(s.weight_kg)));
  const top = work.filter((s) => lbOf(s.weight_kg) === load);
  return { title, load, sets: top };
}

function progress(ex, perf, routineId, cur, own) {
  // ex = routine exercise, perf = decide() of the logged exercise, cur = routine's load,
  // own = this routine is the one that was done (holds then follow the logged load).
  const sets = ex.sets.filter((s) => s.type === "normal");
  const hi = Math.max(0, ...sets.map((s) => (s.rep_range && s.rep_range.end) || 0));
  const lo = Math.min(...sets.map((s) => (s.rep_range && s.rep_range.start) || Infinity));
  let verdict = "hold", load = own ? perf.load : cur, why;
  // Add load when every working set reaches the top of the rep range (any RPE); hold otherwise.
  if (!hi) why = "no rep range in the routine";
  else if (HOLD(perf.title)) why = "never progressed (config)";
  else {
    const good = perf.sets.filter((s) => s.reps >= hi).length;
    if (good === perf.sets.length) {
      const dumb = /dumbbell/i.test(perf.title) || /goblet/i.test(perf.title);
      const pair = dumb && !SINGLE_DB.test(perf.title);
      const base = own ? perf.load : cur;
      load = base + (pair ? PAIR_STEP_LB : STEP_LB);
      if (HOME_IDS.has(routineId) && dumb) {
        const cap = pair ? 2 * HOME_DUMBBELL_MAX_LB : HOME_DUMBBELL_MAX_LB;
        if (load > cap) { load = Math.min(base, cap); why = `home dumbbells max ${HOME_DUMBBELL_MAX_LB}${pair ? " each" : ""}`; }
      }
      if (load > base) verdict = "up";
    } else why = `top of ${hi} on ${good} of ${perf.sets.length} sets`;
  }
  return { verdict, load, lo: Number.isFinite(lo) ? lo : null, why };
}

function routineBody(r, changes) {
  return {
    routine: {
      title: r.title, ...(r.notes != null ? { notes: r.notes } : {}),
      exercises: r.exercises.map((ex) => {
        const ch = changes.get(ex.exercise_template_id);
        let notes = ex.notes || "";
        if (ch) {
          notes = notes.replace(/^Auto [^\n]*\n?/, "");
          notes = `${ch.note}${notes ? "\n" + notes : ""}`;
        }
        return {
          exercise_template_id: ex.exercise_template_id,
          superset_id: ex.superset_id ?? ex.supersets_id ?? null,
          rest_seconds: ex.rest_seconds ?? null,
          notes,
          sets: ex.sets.map((s) => {
            const o = { type: s.type || "normal", weight_kg: s.weight_kg ?? null, reps: s.reps ?? null, distance_meters: s.distance_meters ?? null, duration_seconds: s.duration_seconds ?? null, custom_metric: s.custom_metric ?? null };
            if (s.rep_range) o.rep_range = { start: s.rep_range.start ?? null, end: s.rep_range.end ?? null };
            if (ch && o.type === "normal" && o.weight_kg) {
              o.weight_kg = Math.round(ch.load * KG * 1e6) / 1e6;
              if (ch.verdict === "up" && o.reps != null && ch.lo) o.reps = ch.lo;
            }
            return o;
          }),
        };
      }),
    },
  };
}

export async function progressLifts(env, { dry = false } = {}) {
  if (!env.HEVY_API_KEY) return ["progression off: no HEVY_API_KEY"];
  const H = { "api-key": env.HEVY_API_KEY };
  const [code, res] = await http("GET", "https://api.hevyapp.com/v1/workouts?page=1&pageSize=5", H);
  if (code !== 200) return [`hevy workouts HTTP ${code}`];
  const done = JSON.parse((await env.STATE.get("hevy_done")) || "null");
  const all = res.workouts || [];
  if (!done) { // first run: everything already logged was progressed by hand
    await env.STATE.put("hevy_done", JSON.stringify(all.map((w) => w.id)));
    return [`progression armed; ${all.length} earlier workouts marked as handled`];
  }
  const pair = (rid) => Object.entries(ROUTINES).find(([, ids]) => ids.includes(rid));
  const w = all.filter((x) => !done.includes(x.id) && pair(x.routine_id)).sort((a, b) => a.start_time.localeCompare(b.start_time))[0];
  if (!w) return [];
  const [name, ids] = pair(w.routine_id);
  const day = localOf(w.start_time).slice(5, 10).replace("-", "/");
  const out = [`progression for ${w.title} (${day})`];
  const perf = new Map();
  for (const ex of w.exercises || []) { const p = decide(ex); if (p) perf.set(ex.exercise_template_id, p); }
  let ok = true;
  for (const rid of ids) {
    const [c, g] = await http("GET", `https://api.hevyapp.com/v1/routines/${rid}`, H);
    const r = g && (g.routine || g);
    if (c !== 200 || !r || !r.exercises) { out.push(`  ERROR reading routine ${rid}: HTTP ${c}`); ok = false; continue; }
    const changes = new Map();
    for (const ex of r.exercises) {
      const p = perf.get(ex.exercise_template_id);
      if (!p) continue;
      const cur = Math.max(0, ...ex.sets.filter((s) => s.type === "normal" && s.weight_kg).map((s) => lbOf(s.weight_kg)));
      if (!cur) continue;
      const v = progress(ex, p, rid, cur, rid === w.routine_id);
      if (v.verdict !== "up" && v.load === cur) continue;
      const reps = p.sets.map((s) => `${s.reps}${s.rpe ? "@" + s.rpe : ""}`).join(", ");
      const note = v.verdict === "up" ? `Auto ${day}: up to ${v.load} lb (logged ${p.load} x ${reps}).` : `Auto ${day}: hold ${v.load} lb (${reps}; ${v.why}).`;
      changes.set(ex.exercise_template_id, { ...v, note });
      out.push(`  ${r.title}: ${ex.title} ${cur} -> ${v.load} lb${v.verdict === "up" ? "" : ` (hold: ${v.why})`}`);
    }
    if (!changes.size) { out.push(`  ${r.title}: no load changes`); continue; }
    if (dry) continue;
    const body = routineBody(r, changes);
    const [pc] = await http("PUT", `https://api.hevyapp.com/v1/routines/${rid}`, H, body);
    if (pc !== 200) { out.push(`  ERROR updating ${r.title}: HTTP ${pc}`); ok = false; continue; }
    const [rc, back] = await http("GET", `https://api.hevyapp.com/v1/routines/${rid}`, H);
    const rb = back && (back.routine || back);
    const bad = rc !== 200 ? ["read-back failed"] : [...changes].filter(([tid, ch]) => {
      const ex = (rb.exercises || []).find((e) => e.exercise_template_id === tid);
      return !ex || ex.sets.some((s) => s.type === "normal" && s.weight_kg && lbOf(s.weight_kg) !== ch.load);
    }).map(([tid]) => tid);
    if (rc === 200 && rb.exercises.length !== r.exercises.length) bad.push("exercise count changed");
    out.push(bad.length ? `  ERROR read-back ${r.title}: ${bad.join(", ")}` : `  ${r.title}: updated and read back`);
    if (bad.length) ok = false;
  }
  if (!dry && ok) await env.STATE.put("hevy_done", JSON.stringify([w.id, ...done].slice(0, 30)));
  return out;
}

export async function appendLog(env, why, lines) {
  if (!lines.length) return;
  const old = JSON.parse((await env.STATE.get("sync_log")) || "[]");
  await env.STATE.put("sync_log", JSON.stringify([...old, `-- ${why}`, ...lines].slice(-200)));
}

// ---------- routes ----------
const STRAVA = "https://www.strava.com";
const TODOIST = "https://api.todoist.com/api/v1";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const authed = same(url.searchParams.get("key") || "", env.SETUP_KEY || "");
    try {
      if (url.pathname === "/strava" && !on("strava")) return new Response("Not found", { status: 404 });
      if (url.pathname === "/strava" && request.method === "GET") return verify(url, env);
      if (url.pathname === "/strava" && request.method === "POST") {
        const event = await request.json().catch(() => null);
        // Strava wants a 200 within 2 seconds; do the work in the background.
        if (event) ctx.waitUntil(handleEvent(event, env).catch((e) => log(env, { error: String(e), event })));
        return new Response("ok");
      }
      if (url.pathname === "/hevy" && request.method === "POST") {
        const auth = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
        if (!same(auth, env.HEVY_WEBHOOK_TOKEN || "")) return new Response("Not found", { status: 404 });
        ctx.waitUntil(runOnce(env, "hevy")); // Hevy wants a 200 within 5 s
        return new Response("ok");
      }
      if (url.pathname === "/auth" && authed) return startAuth(url, env);
      if (url.pathname === "/callback") return finishAuth(url, env);
      if (url.pathname === "/subscribe" && authed) return subscribe(url, env);
      if (url.pathname === "/status" && authed) return status(env);
      if (url.pathname === "/run" && authed) return new Response((await runOnce(env, "manual")).join("\n") + "\n");
      const dry = url.searchParams.get("dry") === "1";
      if (url.pathname === "/plan" && authed && on("planner")) {
        const l = await planWeek(env, { dry, force: url.searchParams.get("force") === "1" });
        await appendLog(env, dry ? "plan (preview)" : "plan (manual)", l);
        return new Response(l.join("\n") + "\n");
      }
      if (url.pathname === "/progress" && authed && on("progression")) {
        const l = await progressLifts(env, { dry });
        await appendLog(env, dry ? "progress (preview)" : "progress (manual)", l);
        return new Response((l.join("\n") || "nothing new") + "\n");
      }
      return new Response("Not found", { status: 404 });
    } catch (e) {
      return new Response("Error: " + e.message, { status: 500 });
    }
  },
  async scheduled(event, env, ctx) {
    // Each cron gets its own invocation, so each stays under the subrequest limit.
    if (event.cron === PLAN_CRON) {
      if (!on("planner")) return;
      if (!syncOn(env)) return;
      ctx.waitUntil(planWeek(env).catch((e) => [`PLAN FAILED: ${e.message}`]).then((l) => appendLog(env, "plan", l)));
    } else if (event.cron === PROGRESS_CRON) {
      if (!on("progression")) return;
      if (!env.HEVY_API_KEY) return;
      ctx.waitUntil(progressLifts(env).catch((e) => [`PROGRESSION FAILED: ${e.message}`]).then((l) => appendLog(env, "progress", l)));
    } else ctx.waitUntil(runOnce(env, "cron"));
  },
};

// ---------- Strava webhook ----------
function verify(url, env) {
  if (url.searchParams.get("hub.verify_token") !== env.SETUP_KEY) return new Response("Forbidden", { status: 403 });
  return Response.json({ "hub.challenge": url.searchParams.get("hub.challenge") });
}

async function handleEvent(ev, env) {
  if (ev.object_type !== "activity" || ev.aspect_type !== "create") return;
  const athlete = await env.STATE.get("athlete_id");
  if (athlete && String(ev.owner_id) !== athlete) return log(env, { skip: "other athlete", id: ev.object_id });
  const token = await stravaAccessToken(env);
  const r = await fetch(`${STRAVA}/api/v3/activities/${ev.object_id}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`Strava activity ${ev.object_id}: HTTP ${r.status}`);
  const a = await r.json();
  const verdict = qualifies(a, Number(env.MIN_MINUTES || 15));
  const day = String(a.start_date_local || "").slice(0, 10);
  if (!verdict.ok) return log(env, { activity: a.name, sport: a.sport_type, day, skip: verdict.why });
  if (!syncOn(env)) {
    if (verdict.kind === "Lift") return log(env, { activity: a.name, sport: a.sport_type, day, skip: "lift (handled once the sync is on)" });
    const done = await completeTodaysTask(env, day, a.moving_time || 0);
    return log(env, { activity: a.name, sport: a.sport_type, day, ...done });
  }
  if (verdict.kind !== "Run") {
    const recent = JSON.parse((await env.STATE.get("strava_recent")) || "[]").filter((x) => x.id !== String(a.id));
    recent.unshift({ id: String(a.id), day, name: a.name || "", kind: verdict.kind });
    await env.STATE.put("strava_recent", JSON.stringify(recent.slice(0, 10)));
  }
  const lines = await runOnce(env, "strava");
  const done = lines.find((l) => l.includes(`strava:${a.id}`));
  return log(env, { activity: a.name, sport: a.sport_type, day, result: done ? done.slice(17) : "synced; no Planned ride row that day" });
}

// Rides and runs of MIN_MINUTES or more; Hevy lifts reach Strava as WeightTraining named after
// the routine ("Lower · Home"), so those count as a Lift when the name holds a HEVY_ROUTINES key.
function qualifies(a, minMinutes) {
  const sport = a.sport_type || a.type || "";
  if (/WeightTraining|Workout|Crossfit/.test(sport)) {
    return Object.keys(HEVY_ROUTINES).some((w) => (a.name || "").toLowerCase().includes(w.toLowerCase()))
      ? { ok: true, kind: "Lift" } : { ok: false, why: `strength session without a Workout name (${Object.keys(HEVY_ROUTINES).join(", ")}) in its title` };
  }
  const isRide = /Ride$/.test(sport), isRun = /Run$/.test(sport);
  if (!isRide && !isRun) return { ok: false, why: `not a ride, run or lift (${sport})` };
  if ((a.moving_time || 0) < minMinutes * 60) return { ok: false, why: `under ${minMinutes} min` };
  return { ok: true, kind: isRide ? "Ride" : "Run" };
}

// Used only while the sync is off: tick the day's "Ride"/"Easy spin" task by name.
async function completeTodaysTask(env, day, movingSec) {
  const names = (env.TASK_NAMES || "Ride,Easy spin").split(",").map((n) => n.trim().toLowerCase()).filter(Boolean);
  const headers = { Authorization: `Bearer ${env.TODOIST_TOKEN}` };
  let cursor = null, all = [];
  do {
    const q = new URLSearchParams({ project_id: TODOIST_PROJECT, limit: "200" });
    if (cursor) q.set("cursor", cursor);
    const r = await fetch(`${TODOIST}/tasks?${q}`, { headers });
    if (!r.ok) throw new Error(`Todoist tasks: HTTP ${r.status}`);
    const page = await r.json();
    all = all.concat(page.results || []);
    cursor = page.next_cursor;
  } while (cursor);
  const candidates = all.filter((t) => t.due && String(t.due.date).slice(0, 10) === day && names.some((n) => t.content.trim().toLowerCase().startsWith(n)));
  if (!candidates.length) return { result: `no ride task due ${day}, nothing changed` };
  const mins = (t) => (!t.duration ? 60 : t.duration.unit === "day" ? t.duration.amount * 1440 : t.duration.amount);
  candidates.sort((x, y) => Math.abs(mins(x) * 60 - movingSec) - Math.abs(mins(y) * 60 - movingSec));
  const match = candidates[0];
  const c = await fetch(`${TODOIST}/tasks/${match.id}/close`, { method: "POST", headers });
  if (!c.ok) throw new Error(`Todoist close ${match.id}: HTTP ${c.status}`);
  return { result: `ticked off "${match.content}" due ${day}` };
}

// ---------- Strava OAuth (one-time) ----------
function startAuth(url, env) {
  const q = new URLSearchParams({ client_id: env.STRAVA_CLIENT_ID, redirect_uri: `${url.origin}/callback`, response_type: "code", approval_prompt: "auto", scope: "activity:read_all", state: env.SETUP_KEY });
  return Response.redirect(`${STRAVA}/oauth/authorize?${q}`, 302);
}

async function finishAuth(url, env) {
  if (url.searchParams.get("state") !== env.SETUP_KEY) return new Response("Forbidden", { status: 403 });
  if (url.searchParams.get("error")) return new Response("Strava access was not granted.", { status: 400 });
  const r = await fetch(`${STRAVA}/oauth/token`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, code: url.searchParams.get("code"), grant_type: "authorization_code" }),
  });
  const t = await r.json();
  if (!r.ok || !t.refresh_token) return new Response("Token exchange failed: " + JSON.stringify(t), { status: 400 });
  await saveTokens(env, t);
  if (t.athlete && t.athlete.id) await env.STATE.put("athlete_id", String(t.athlete.id));
  return new Response(`Connected Strava for ${t.athlete ? t.athlete.firstname : "you"}. Next: open /subscribe?key=... once.`);
}

async function stravaAccessToken(env) {
  const cached = JSON.parse((await env.STATE.get("tokens")) || "null");
  if (!cached) throw new Error("Strava not connected yet: open /auth?key=...");
  if (cached.expires_at - 300 > Date.now() / 1000) return cached.access_token;
  const r = await fetch(`${STRAVA}/oauth/token`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, grant_type: "refresh_token", refresh_token: cached.refresh_token }),
  });
  const t = await r.json();
  if (!r.ok || !t.access_token) throw new Error("Strava token refresh failed: HTTP " + r.status);
  await saveTokens(env, t);
  return t.access_token;
}

const saveTokens = (env, t) => env.STATE.put("tokens", JSON.stringify({ access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at }));

async function subscribe(url, env) {
  const body = new URLSearchParams({ client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, callback_url: `${url.origin}/strava`, verify_token: env.SETUP_KEY });
  const r = await fetch(`${STRAVA}/api/v3/push_subscriptions`, { method: "POST", body });
  const text = await r.text();
  return new Response((r.ok ? "Subscribed. Strava will now notify this worker on every upload.\n" : "Strava said:\n") + text, { status: r.ok ? 200 : 400 });
}

// ---------- log / status ----------
async function log(env, entry) {
  const list = JSON.parse((await env.STATE.get("log")) || "[]");
  list.unshift({ at: new Date().toISOString(), ...entry });
  await env.STATE.put("log", JSON.stringify(list.slice(0, 15)));
}

async function status(env) {
  const connected = !!(await env.STATE.get("tokens"));
  const list = JSON.parse((await env.STATE.get("log")) || "[]");
  const sync = JSON.parse((await env.STATE.get("sync_log")) || "[]").slice(-40);
  return Response.json({ strava_connected: connected, sync_on: syncOn(env), hevy_key: !!env.HEVY_API_KEY, intervals_key: !!env.INTERVALS_API_KEY, last_events: list, sync_log: sync }, { headers: { "Cache-Control": "no-store" } });
}
