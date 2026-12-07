// hevy-progression (extra): double progression for Hevy routines, no AI.
// After you log a workout from one of your routines, each exercise where every working set
// reached the top of its rep range gets more load next time, with reps back to the bottom
// of the range. Otherwise the load holds. Exercises are never added, removed or swapped.
// A note "Auto MM/DD: up to 55 lb (logged 50 x 12, 12, 12)." goes on top of the exercise
// note; the rest of your note is kept. Every change is read back to check it took.
//
// options:
//   groups       { "Upper A": ["<gym routine id>", "<home routine id>"], ... }: routines that are the
//                same day; logging any of them updates all of them
//   unit         "lb" (default) or "kg"
//   step         load added to a barbell, machine or single dumbbell (default 5 lb / 2.5 kg)
//   pairStep     added to a pair of dumbbells, both together (default 10 lb / 5 kg)
//   maxDumbbell  optional { "<routine id>": 50 }: the heaviest dumbbell you have where that routine is done
//   neverProgress optional regex of exercise names that always hold, e.g. "lateral raise|pull[- ]?up"
// Secret: HEVY_API_KEY (Hevy Pro, Settings > Developer). The first run only marks your past
// workouts as handled.
const API = "https://api.hevyapp.com/v1";
const KG = 0.45359237;
const SINGLE = /goblet|single[- ]arm|one[- ]arm|1[- ]arm|single[- ]leg/i;

export function settings(o) {
  const kg = o.unit === "kg";
  return { kg, step: o.step ?? (kg ? 2.5 : 5), pairStep: o.pairStep ?? (kg ? 5 : 10), never: o.neverProgress ? new RegExp(o.neverProgress, "i") : null, max: o.maxDumbbell || {} };
}
const toUnit = (s, w) => (s.kg ? Math.round(w * 4) / 4 : Math.round(w / KG));
const fromUnit = (s, x) => (s.kg ? x : Math.round(x * KG * 1e6) / 1e6);

/** The heaviest working sets of a logged exercise. */
export function performed(s, ex) {
  const work = (ex.sets || []).filter((x) => x.type === "normal" && x.weight_kg > 0 && x.reps);
  if (!work.length) return null;
  const load = Math.max(...work.map((x) => toUnit(s, x.weight_kg)));
  return { title: ex.title || "", load, sets: work.filter((x) => toUnit(s, x.weight_kg) === load) };
}

/** up or hold, and the new load, for one routine exercise. */
export function decide(s, ex, perf, cur, own, routineId) {
  const sets = ex.sets.filter((x) => x.type === "normal");
  const hi = Math.max(0, ...sets.map((x) => (x.rep_range && x.rep_range.end) || 0));
  const lo = Math.min(...sets.map((x) => (x.rep_range && x.rep_range.start) || Infinity));
  const base = own ? perf.load : cur;
  let load = base, verdict = "hold", why;
  if (!hi) why = "no rep range in the routine";
  else if (s.never && s.never.test(perf.title)) why = "set to never progress";
  else {
    const good = perf.sets.filter((x) => x.reps >= hi).length;
    if (good < perf.sets.length) why = `top of ${hi} on ${good} of ${perf.sets.length} sets`;
    else {
      const dumb = /dumbbell|goblet/i.test(perf.title), pair = dumb && !SINGLE.test(perf.title);
      load = base + (pair ? s.pairStep : s.step);
      const cap = s.max[routineId];
      if (dumb && cap && load > (pair ? 2 * cap : cap)) { load = Math.min(base, pair ? 2 * cap : cap); why = `heaviest dumbbell there is ${cap}`; }
      else verdict = "up";
    }
  }
  return { verdict, load, lo: Number.isFinite(lo) ? lo : null, why };
}

async function hevy(env, method, path, body) {
  const r = await fetch(API + path, { method, headers: { "api-key": env.HEVY_API_KEY, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`Hevy ${method} ${path}: HTTP ${r.status}`);
  return j && (j.routine || j);
}

function routineBody(s, r, changes) {
  return { routine: { title: r.title, ...(r.notes != null ? { notes: r.notes } : {}), exercises: r.exercises.map((ex) => {
    const ch = changes.get(ex.exercise_template_id);
    let notes = ex.notes || "";
    if (ch) { notes = notes.replace(/^Auto [^\n]*\n?/, ""); notes = ch.note + (notes ? "\n" + notes : ""); }
    return { exercise_template_id: ex.exercise_template_id, superset_id: ex.superset_id ?? ex.supersets_id ?? null, rest_seconds: ex.rest_seconds ?? null, notes,
      sets: ex.sets.map((x) => {
        const o = { type: x.type || "normal", weight_kg: x.weight_kg ?? null, reps: x.reps ?? null, distance_meters: x.distance_meters ?? null, duration_seconds: x.duration_seconds ?? null, custom_metric: x.custom_metric ?? null };
        if (x.rep_range) o.rep_range = { start: x.rep_range.start ?? null, end: x.rep_range.end ?? null };
        if (ch && o.type === "normal" && o.weight_kg) { o.weight_kg = fromUnit(s, ch.load); if (ch.verdict === "up" && o.reps != null && ch.lo) o.reps = ch.lo; }
        return o;
      }) };
  }) } };
}

export async function run(ctx, o) {
  const { env, log, dryRun, state } = ctx;
  if (!env.HEVY_API_KEY) throw new Error("HEVY_API_KEY secret is not set");
  const s = settings(o), u = s.kg ? "kg" : "lb";
  const res = await hevy(env, "GET", "/workouts?page=1&pageSize=5");
  const all = res.workouts || [];
  const done = await state.get("done");
  if (!done) { await state.put("done", all.map((w) => w.id)); log(`armed: ${all.length} earlier workouts marked as handled`); return 0; }
  const groupOf = (rid) => Object.entries(o.groups || {}).find(([, ids]) => ids.includes(rid));
  const w = all.filter((x) => !done.includes(x.id) && groupOf(x.routine_id)).sort((a, b) => a.start_time.localeCompare(b.start_time))[0];
  if (!w) { log("no new workout from a listed routine"); return 0; }
  const [, ids] = groupOf(w.routine_id);
  const day = w.start_time.slice(5, 10).replace("-", "/");
  log(`progression for ${w.title} (${day})`);
  const perf = new Map();
  for (const ex of w.exercises || []) { const p = performed(s, ex); if (p) perf.set(ex.exercise_template_id, p); }
  let ok = true;
  for (const rid of ids) {
    const r = await hevy(env, "GET", `/routines/${rid}`);
    const changes = new Map();
    for (const ex of r.exercises || []) {
      const p = perf.get(ex.exercise_template_id);
      if (!p) continue;
      const cur = Math.max(0, ...ex.sets.filter((x) => x.type === "normal" && x.weight_kg).map((x) => toUnit(s, x.weight_kg)));
      if (!cur) continue;
      const v = decide(s, ex, p, cur, rid === w.routine_id, rid);
      if (v.verdict !== "up" && v.load === cur) continue;
      const reps = p.sets.map((x) => x.reps).join(", ");
      const note = v.verdict === "up" ? `Auto ${day}: up to ${v.load} ${u} (logged ${p.load} x ${reps}).` : `Auto ${day}: hold ${v.load} ${u} (${reps}; ${v.why}).`;
      changes.set(ex.exercise_template_id, { ...v, note });
      log(`  ${r.title}: ${ex.title} ${cur} -> ${v.load} ${u}${v.verdict === "up" ? "" : ` (hold: ${v.why})`}`);
    }
    if (!changes.size) { log(`  ${r.title}: no load changes`); continue; }
    if (dryRun) { log(`  DRY RUN: would update ${r.title}`); continue; }
    await hevy(env, "PUT", `/routines/${rid}`, routineBody(s, r, changes));
    const back = await hevy(env, "GET", `/routines/${rid}`);
    const bad = [...changes].filter(([tid, ch]) => { const ex = (back.exercises || []).find((e) => e.exercise_template_id === tid); return !ex || ex.sets.some((x) => x.type === "normal" && x.weight_kg && toUnit(s, x.weight_kg) !== ch.load); });
    if (bad.length || back.exercises.length !== r.exercises.length) { ok = false; log(`  ERROR: ${r.title} did not read back as written`); }
    else log(`  ${r.title}: updated and read back`);
  }
  if (ok) await state.put("done", [w.id, ...done].slice(0, 30));
  return ok ? 0 : 1;
}
