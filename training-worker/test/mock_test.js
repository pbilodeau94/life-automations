// Smoke test: runs the sync, the planner (preview) and Hevy progression against fake
// Notion, Todoist, Intervals.icu and Hevy APIs. No network, no tokens needed.
// Usage: npm test
import { HEVY_ROUTINES, NOTION_DB } from "../src/config.js";

const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
const T = (s) => ({ title: [{ plain_text: s }] });
const RT = (s) => ({ rich_text: s ? [{ plain_text: s }] : [] });
const SEL = (s) => ({ select: s ? { name: s } : null });
const today = new Date().toISOString().slice(0, 10);
const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
const row = (id, session, when, type, workout, status = "Planned") => ({
  id, last_edited_time: "2026-12-01T00:00:00.000Z",
  properties: { Session: T(session), When: { date: { start: when } }, Type: SEL(type), Workout: SEL(workout), Minutes: { number: 60 },
    Status: SEL(status), Notes: RT(""), Location: SEL("Indoor trainer"), "Todoist ID": RT(""), "Intervals ID": RT("") },
});
const rows = [row("r1", "Easy aerobic 60", `${tomorrow}T18:00:00.000-05:00`, "Ride", "Easy ride"), row("r2", "Lower", `${today}T07:00:00.000-05:00`, "Lift", "Lower")];
const gym = HEVY_ROUTINES.Lower.gym;
const tpl = "TPL1";
const routine = { id: gym, title: "Lower", exercises: [{ exercise_template_id: tpl, title: "Squat (Barbell)", notes: "", sets: [1, 2, 3].map(() => ({ type: "normal", weight_kg: 100 * 0.45359237, reps: 8, rep_range: { start: 6, end: 8 } })) }] };
let workouts = [{ id: "w0", title: "Lower", routine_id: gym, start_time: "2026-11-30T12:00:00Z", exercises: [] }];
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url)), m = init.method || "GET";
  calls.push(`${m} ${u.host}${u.pathname}`);
  if (u.host === "api.notion.com") {
    if (u.pathname.endsWith("/query")) { if (!u.pathname.includes(NOTION_DB)) throw new Error("wrong db"); return json({ results: rows, has_more: false }); }
    return json({ id: "new", last_edited_time: "2026-12-02T00:00:00.000Z" });
  }
  if (u.host === "api.todoist.com") {
    if (u.pathname.endsWith("/tasks") && m === "GET") return json({ results: [], next_cursor: null });
    if (u.pathname.includes("/completed/")) return json({ items: [] });
    return json({ id: "td" + calls.length, content: "x", description: "" });
  }
  if (u.host === "intervals.icu") {
    if (u.pathname.endsWith("/wellness")) return json([{ id: today, ctl: 50, atl: 70, restingHR: 50 }]);
    if (u.pathname.endsWith("/activities")) return json([]);
    if (u.pathname.endsWith("/events") && m === "GET") return json([]);
    return json({ id: 777 });
  }
  if (u.host === "api.hevyapp.com") {
    if (u.pathname === "/v1/workouts") return json({ workouts });
    if (u.pathname.startsWith("/v1/routines/") && m === "GET") return json({ routine });
    if (u.pathname.startsWith("/v1/routines/") && m === "PUT") {
      const body = JSON.parse(init.body);
      routine.exercises = body.routine.exercises.map((e, i) => ({ ...routine.exercises[i], ...e }));
      return json({ routine });
    }
  }
  throw new Error("unexpected fetch " + url);
};
const kv = new Map();
const env = {
  NOTION_TOKEN: "x", TODOIST_TOKEN: "x", INTERVALS_API_KEY: "x", HEVY_API_KEY: "x", SETUP_KEY: "k", SYNC_ENABLED: "1",
  STATE: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v), delete: async (k) => kv.delete(k) },
};
const w = (await import("../src/worker.js")).default;
const go = async (path) => (await w.fetch(new Request(`https://x${path}${path.includes("?") ? "&" : "?"}key=k`), env, { waitUntil() {} })).text();
let failed = 0;
const check = (name, ok, text) => { if (!ok) failed++; console.log(`---- ${name} ${ok ? "ok" : "FAILED"}\n${text.trim()}`); };

const run = await go("/run");
check("sync", /TRAINING SYNC ok/.test(run) && /todoist created/.test(run) && /intervals created/.test(run), run);
const plan = await go("/plan?dry=1");
check("plan (preview)", /would add/.test(plan) && /Tempo swapped|form/.test(plan), plan);
const arm = await go("/progress");
check("progress arms", /armed/.test(arm), arm);
workouts = [{ id: "w1", title: "Lower", routine_id: gym, start_time: new Date().toISOString(), exercises: [{ exercise_template_id: tpl, title: "Squat (Barbell)", sets: [1, 2, 3].map(() => ({ type: "normal", weight_kg: 100 * 0.45359237, reps: 8 })) }] }, ...workouts];
const prog = await go("/progress");
check("progress up", /100 -> 105 lb/.test(prog) && /updated and read back/.test(prog) && /^Auto/.test(routine.exercises[0].notes), prog);
const status = JSON.parse(await go("/status"));
check("status", status.sync_on === true, `sync_on=${status.sync_on}`);
const nf = await w.fetch(new Request("https://x/run?key=wrong"), env, {});
check("auth", nf.status === 404, `wrong key -> ${nf.status}`);
console.log(failed ? `${failed} FAILED` : "all ok");
process.exit(failed ? 1 : 0);
