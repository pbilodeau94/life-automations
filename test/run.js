// Tests every recipe against fakes (test/fakes.js): no network, no accounts. `npm test`
import assert from "node:assert/strict";
import { World, MemKV } from "./fakes.js";
import { Notion, localToday, addDays, setTimezone } from "../src/core/lib.js";
import { prepare, runJob, fetchHandler, isDue, resolve } from "../src/core/engine.js";
import { parseFeed } from "../src/recipes/rss-to-notion.js";
import { categorize } from "../src/recipes/auto-categorize.js";
import { decide, settings, performed } from "../src/extras/hevy-progression.js";

Notion.paceMs = 0;
let world, failed = 0, passed = 0;
const env = () => ({ NOTION_TOKEN: "n", TODOIST_TOKEN: "t", SETUP_KEY: "k", CAPTURE_TOKEN: "c", GITHUB_GIST_TOKEN: "g", HEVY_API_KEY: "h",
  STRAVA_CLIENT_ID: "1", STRAVA_CLIENT_SECRET: "s", STRAVA_REFRESH_TOKEN: "r", LIVE_JOBS: "all", STATE: new MemKV() });
async function job(e, spec, opts = {}) {
  const jobs = prepare({ timezone: "America/New_York", jobs: [{ name: "j", ...spec }] });
  const r = await runJob(e, jobs.j, { quiet: true, ...opts });
  if (r.rc && !opts.allowFail) console.log(r.lines.join("\n"));
  return r;
}
async function t(name, fn) {
  world = new World();
  globalThis.fetch = (u, i) => world.fetch(u, i);
  try { await fn(); passed++; console.log("ok   " + name); }
  catch (e) { failed++; console.log("FAIL " + name + "\n     " + (e.stack || e).toString().split("\n").slice(0, 3).join("\n     ")); }
}
setTimezone("America/New_York");
const today = localToday();

await t("engine: schedules, env references, preview", async () => {
  const jobs = prepare({ timezone: "UTC", jobs: [{ name: "a", recipe: "auto-title", at: "07:00", days: ["mon"], options: {} }, { name: "b", recipe: "auto-title", every: "15m" }, { name: "c", recipe: "auto-title", enabled: false }] });
  assert.deepEqual(Object.keys(jobs), ["a", "b"]);
  assert.equal(isDue(jobs.a, new Date("2026-12-07T07:02:00Z")), true);   // a Monday
  assert.equal(isDue(jobs.a, new Date("2026-12-08T07:02:00Z")), false);
  assert.equal(isDue(jobs.b, new Date("2026-12-08T10:31:00Z")), true);
  assert.equal(isDue(jobs.b, new Date("2026-12-08T10:36:00Z")), false);
  assert.deepEqual(resolve({ a: "env:X", b: "u?k=${Y}" }, { X: "1", Y: "2" }), { a: "1", b: "u?k=2" });
  assert.throws(() => prepare({ jobs: [{ name: "x", recipe: "nope" }] }), /no recipe/);
  setTimezone("America/New_York");
});

await t("notion-todoist: creates tasks, adopts, checks off, skips, pulls moves", async () => {
  const db = world.db({ Name: "title", Date: "date", Status: "select", "Todoist ID": "rich_text" }, [
    { Name: "Run", Date: today, Status: "Planned" }, { Name: "Swim", Date: addDays(today, 1), Status: "Planned" }, { Name: "Old", Date: addDays(today, -40), Status: "Planned" }]);
  const e = env(), spec = { recipe: "notion-todoist", options: { database: db, project: "proj1" } };
  // preview writes nothing
  e.LIVE_JOBS = ""; await job(e, spec); assert.equal(Object.keys(world.tasks).length, 0); e.LIVE_JOBS = "all";
  await job(e, spec);
  assert.equal(Object.keys(world.tasks).length, 2, "two tasks, the old row is outside the window");
  const rows = world.rows(db);
  assert.ok(rows[0]["Todoist ID"]);
  await job(e, spec); assert.equal(Object.keys(world.tasks).length, 2, "second run makes nothing new");
  const run = Object.values(world.tasks).find((x) => x.content === "Run"), swim = Object.values(world.tasks).find((x) => x.content === "Swim");
  run.checked = true; swim.is_deleted = true;
  await job(e, spec);
  assert.equal(world.rows(db)[0].Status, "Done");
  assert.equal(world.rows(db)[1].Status, "Skipped");
});

await t("notion-todoist: a date moved in Todoist moves the row", async () => {
  const db = world.db({ Name: "title", Date: "date", Status: "select", "Todoist ID": "rich_text" }, [{ Name: "Ride", Date: addDays(today, 1), Status: "Planned" }]);
  const e = env(), spec = { recipe: "notion-todoist", options: { database: db, project: "proj1" } };
  await job(e, spec); await job(e, spec);
  const task = Object.values(world.tasks)[0];
  task.due = { date: addDays(today, 3) };
  await job(e, spec);
  assert.equal(world.rows(db)[0].Date, addDays(today, 3));
});

await t("template-planner: adds next week once, keeps rows already there", async () => {
  const db = world.db({ Name: "title", Date: "date", Status: "select", Minutes: "number" });
  const mon = addDays(today, 7 - ((new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7));
  world.addRow(db, { Name: "Long run", Date: addDays(mon, 6) });
  const spec = { recipe: "template-planner", options: { database: db, defaults: { Status: "Planned" }, week: [
    { day: "mon", time: "17:00", title: "Lower body", properties: { Minutes: 50 } }, { day: "sat", title: "Long run" }] } };
  const e = env();
  await job(e, spec); await job(e, spec);
  const rows = world.rows(db);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].Minutes, 50); assert.equal(rows[1].Status, "Planned"); assert.match(rows[1].Date, new RegExp(`^${mon}T17:00`));
});

await t("activity-checkoff: polling marks the matching row done", async () => {
  const db = world.db({ Name: "title", Date: "date", Status: "select", Type: "select" }, [
    { Name: "Easy ride", Date: today + "T06:30:00-05:00", Status: "Planned", Type: "Ride" }, { Name: "Upper body", Date: today, Status: "Planned", Type: "Lift" }]);
  world.strava = [{ id: 1, name: "Morning Ride", sport_type: "VirtualRide", moving_time: 2700, start_date_local: today + "T06:40:00Z" },
    { id: 2, name: "Upper body · Gym", sport_type: "WeightTraining", moving_time: 3000, start_date_local: today + "T12:00:00Z" },
    { id: 3, name: "Walk", sport_type: "Walk", moving_time: 3000, start_date_local: today + "T15:00:00Z" }];
  const spec = { recipe: "activity-checkoff", options: { database: db, sports: { Ride: ["Ride", "VirtualRide"], Lift: ["WeightTraining"] } } };
  const e = env();
  await job(e, spec);
  assert.deepEqual(world.rows(db).map((r) => r.Status), ["Done", "Done"]);
  const again = await job(e, spec);
  assert.ok(again.lines.some((l) => l.includes("no new activities")));
});

await t("activity-checkoff: webhook verify and event", async () => {
  const db = world.db({ Name: "title", Date: "date", Status: "select", Type: "select" }, [{ Name: "Run", Date: today, Status: "Planned", Type: "Run" }]);
  world.strava = [{ id: 9, name: "Run", sport_type: "Run", moving_time: 1800, start_date_local: today + "T07:00:00Z" }];
  const e = env(), jobs = prepare({ timezone: "America/New_York", jobs: [{ name: "strava", recipe: "activity-checkoff", live: true, options: { database: db, sports: { Run: ["Run"] } } }] });
  const v = await fetchHandler(new Request("https://w.example/strava/webhook?hub.verify_token=k&hub.challenge=abc"), e, jobs);
  assert.deepEqual(await v.json(), { "hub.challenge": "abc" });
  const pending = [];
  const r = await fetchHandler(new Request("https://w.example/strava/webhook", { method: "POST", body: JSON.stringify({ object_type: "activity", aspect_type: "create", object_id: 9 }) }), e, jobs, { waitUntil: (p) => pending.push(p) });
  assert.equal(r.status, 200); await Promise.all(pending);
  assert.equal(world.rows(db)[0].Status, "Done");
});

await t("rss-to-notion: parses RSS and Atom, adds new items once", async () => {
  world.feed = `<rss><channel><item><title>Dune</title><link>https://x.example/dune</link><guid>g1</guid><pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate><x:rating>4.5</x:rating><description><![CDATA[<img src="https://img.example/d.jpg"> Great]]></description></item>
  <item><title>Arrival &amp; more</title><link>https://x.example/arrival</link><guid>g2</guid></item></channel></rss>`;
  assert.equal(parseFeed(`<feed><entry><title>A</title><link href="https://a.example/1"/><id>tag:1</id><updated>2026-12-01T00:00:00Z</updated></entry></feed>`)[0].link, "https://a.example/1");
  const db = world.db({ Name: "title", Link: "url", Seen: "date", Rating: "number" }, [{ Name: "Arrival & more" }]);
  const spec = { recipe: "rss-to-notion", options: { feed: "https://feed.example/rss", database: db, cover: true, map: { Name: "title", Link: "link", Seen: "date", Rating: "x:rating" } } };
  const e = env();
  await job(e, spec); await job(e, spec);
  const rows = world.rows(db);
  assert.equal(rows.length, 2, "Arrival was already there, Dune added once");
  assert.equal(rows[1].Rating, 4.5); assert.equal(rows[1].Seen.slice(0, 10), "2026-12-01");
});

await t("csv-to-notion: adds, updates mapped columns, keeps hand edits, marks missing", async () => {
  const db = world.db({ Name: "title", "Item ID": "rich_text", Qty: "number", Notes: "rich_text", Status: "select" }, [
    { Name: "Old name", "Item ID": "1", Qty: 2, Notes: "mine" }, { Name: "Gone", "Item ID": "3", Qty: 1 }]);
  world.csv = 'Id,Name,Qty,Note\n1,"Widget, large",5,from app\n2,Gadget,1,from app\n';
  const spec = { recipe: "csv-to-notion", options: { url: "https://csv.example/x", database: db, key: { column: "Id", property: "Item ID" }, map: { Name: "Name", Qty: "Qty", Notes: "Note" }, fillOnly: ["Notes"], missing: { property: "Status", value: "Gone" } } };
  const e = env();
  const r = await job(e, spec);
  const rows = world.rows(db);
  assert.equal(rows[0].Name, "Widget, large"); assert.equal(rows[0].Qty, 5); assert.equal(rows[0].Notes, "mine");
  assert.equal(rows[1].Status, "Gone"); assert.equal(rows[2].Name, "Gadget");
  const again = await job(e, spec);
  assert.ok(again.lines.some((l) => /0 added, 0 updated, 2 same, 0 missing/.test(l)), again.lines.join("\n"));
  world.csv = "Id,Name\n"; assert.equal((await job(e, spec, { allowFail: true })).rc, 1, "an empty export changes nothing");
});

await t("auto-title and auto-categorize", async () => {
  const j = world.db({ Name: "title", Date: "date" });
  world.addRow(j, { Date: "2026-12-05" }); world.addRow(j, { Name: "Kept" }); world.addRow(j, {}, { created: new Date().toISOString() });
  await job(env(), { recipe: "auto-title", options: { database: j } });
  const rows = world.rows(j);
  assert.equal(rows[0].Name, "Saturday, December 5, 2026"); assert.equal(rows[1].Name, "Kept"); assert.ok(rows[2].Date);
  assert.equal(categorize("Bananas (organic)", { Produce: ["banana"] }), "Produce");
  assert.equal(categorize("Café au lait", { Drinks: ["cafe"] }), "Drinks");
  const p = world.db({ Name: "title", Aisle: "select" }, [{ Name: "Milk" }, { Name: "Apples" }, { Name: "Mystery" }, { Name: "Cheese", Aisle: "Deli" }]);
  await job(env(), { recipe: "auto-categorize", options: { database: p, target: "Aisle", rules: { Dairy: ["milk", "cheese"], Produce: ["apple"] } } });
  assert.deepEqual(world.rows(p).map((r) => r.Aisle), ["Dairy", "Produce", null, "Deli"]);
});

await t("capture: token, new page, append, inbox, no double save", async () => {
  const j = world.db({ Name: "title", Date: "date", Type: "select", Mood: "select" });
  const inbox = world.db({ Name: "title", Date: "date", Question: "rich_text", Answer: "rich_text" });
  const e = env(), jobs = prepare({ timezone: "America/New_York", jobs: [{ name: "journal", recipe: "capture", live: true, options: {
    database: j, filter: { property: "Type", value: "Daily" }, dayStartsAt: 0, sections: [{ field: "happened", heading: "What happened" }], fields: [{ field: "mood", property: "Mood" }], questions: ["Q1?", "Q2?"], inbox: { database: inbox } } }] });
  const post = (b, tok = "c") => fetchHandler(new Request(`https://w.example/journal?token=${tok}`, { method: "POST", body: JSON.stringify(b) }), e, jobs);
  assert.equal((await post({ happened: "x" }, "wrong")).status, 404);
  assert.equal((await (await fetchHandler(new Request("https://w.example/journal/question?token=c"), e, jobs)).json()).question, "Q1?");
  assert.match(await (await post({ mood: "Good", happened: "Hiked", answer: "Sleep", question: "Q1?" })).text(), /Saved/);
  assert.match(await (await post({ mood: "Good", happened: "Hiked", answer: "Sleep", question: "Q1?" })).text(), /Already/);
  await post({ mood: "Low", happened: "Dinner" });
  const rows = world.rows(j);
  assert.equal(rows.length, 1); assert.equal(rows[0].Mood, "Good", "a set mood is not overwritten"); assert.equal(rows[0].Type, "Daily");
  const blocks = world.blocks[world.dbs[j].pages[0].id];
  assert.ok(blocks.some((b) => b.type === "heading_2"), "second capture appended under a heading");
  assert.equal(world.rows(inbox).length, 1);
  assert.equal((await (await fetchHandler(new Request("https://w.example/journal/question?token=c"), e, jobs)).json()).question, "Q2?");
});

await t("digest: builds once, refreshes its sections, keeps your notes", async () => {
  const plan = world.db({ Name: "title", Date: "date", Status: "select" });
  const mon = addDays(today, -((new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7));
  world.addRow(plan, { Name: "Did this", Date: addDays(mon, -3), Status: "Done" }); world.addRow(plan, { Name: "Next thing", Date: addDays(mon, 2) });
  const jr = world.db({ Name: "title", Date: "date" });
  const spec = { recipe: "digest", options: { database: jr, sections: [{ heading: "Done", database: plan, filter: { property: "Status", select: { equals: "Done" } } }, { heading: "Coming up", database: plan, range: "next" }] } };
  await job(env(), spec);
  const pid = world.dbs[jr].pages[0].id;
  world.blocks[pid].push({ id: "mine", type: "paragraph", paragraph: { rich_text: [{ plain_text: "my note" }] } });
  world.addRow(plan, { Name: "Also did", Date: addDays(mon, -2), Status: "Done" });
  await job(env(), spec);
  assert.equal(world.dbs[jr].pages.length, 1);
  const texts = world.blocks[pid].map((b) => b[b.type].rich_text.map((r) => r.plain_text).join(""));
  assert.ok(texts.includes("my note")); assert.ok(texts.includes("Also did")); assert.equal(texts.filter((x) => x === "Done").length, 1);
});

await t("progress and stats", async () => {
  const books = world.db({ Name: "title", Finished: "date", Genre: "select", Pages: "number" }, [
    { Name: "A", Finished: today, Genre: "Fiction", Pages: 300 }, { Name: "B", Finished: today, Genre: "Fiction", Pages: 200 }, { Name: "C", Finished: "2001-01-01", Genre: "History", Pages: 100 }]);
  const goals = world.db({ Name: "title" }, [{ Name: "Goals" }]);
  const page = world.dbs[goals].pages[0].id;
  const spec = { recipe: "progress", options: { page, counters: [{ label: "Books read", database: books, goal: 4, filter: { property: "Finished", date: { on_or_after: "{yearStart}" } } }, { label: "Pages", database: books, sum: "Pages" }] } };
  await job(env(), spec); await job(env(), spec);
  const lines = world.blocks[page].map((b) => b.paragraph.rich_text.map((r) => r.plain_text).join(""));
  assert.deepEqual(lines, ["Auto · Books read: 2 / 4 (50%)", "Auto · Pages: 600"]);
  await job(env(), { recipe: "stats", options: { gist: "abc", charts: [{ name: "By genre", database: books, by: "Genre" }, { name: "By month", database: books, by: "month", date: "Finished" }] } });
  assert.deepEqual(world.gist.charts[0].data, [{ label: "Fiction", value: 2 }, { label: "History", value: 1 }]);
  assert.equal(world.gist.charts[1].data[0].label, "2001-01");
});

await t("hevy-progression: up at the top of the range, hold otherwise, reads back", async () => {
  const s = settings({});
  const rex = { sets: [{ type: "normal", weight_kg: 22.68, reps: 8, rep_range: { start: 8, end: 12 } }] };
  const top = performed(s, { title: "Bench Press (Dumbbell)", sets: [{ type: "normal", weight_kg: 22.68, reps: 12 }, { type: "normal", weight_kg: 22.68, reps: 12 }] });
  assert.equal(decide(s, rex, top, 50, true).load, 60, "a pair of dumbbells goes up 10 lb combined");
  const short = performed(s, { title: "Squat (Barbell)", sets: [{ type: "normal", weight_kg: 60, reps: 12 }, { type: "normal", weight_kg: 60, reps: 10 }] });
  assert.equal(decide(s, rex, short, 132, true).verdict, "hold");
  world.hevy.workouts = [{ id: "old", routine_id: "r1", start_time: "2026-12-01T10:00:00Z", title: "Upper", exercises: [] }];
  world.hevy.routines.r1 = { id: "r1", title: "Upper", exercises: [{ exercise_template_id: "e1", title: "Squat (Barbell)", notes: "keep me", sets: [{ type: "normal", weight_kg: 60, reps: 8, rep_range: { start: 8, end: 12 } }] }] };
  const e = env(), spec = { recipe: "hevy-progression", options: { groups: { Upper: ["r1"] } } };
  await job(e, spec); // arms
  world.hevy.workouts.unshift({ id: "new", routine_id: "r1", start_time: "2026-12-05T10:00:00Z", title: "Upper", exercises: [{ exercise_template_id: "e1", title: "Squat (Barbell)", sets: [{ type: "normal", weight_kg: 60, reps: 12 }] }] });
  const r = await job(e, spec);
  assert.equal(r.rc, 0);
  const ex = world.hevy.routines.r1.exercises[0];
  assert.equal(Math.round(ex.sets[0].weight_kg / 0.45359237), 137); assert.match(ex.notes, /^Auto 12\/05: up to 137 lb[\s\S]*keep me$/);
});

await t("engine HTTP: /status needs the key, /run runs a job", async () => {
  const db = world.db({ Name: "title", Date: "date" });
  const e = env(), jobs = prepare({ timezone: "UTC", jobs: [{ name: "titles", recipe: "auto-title", at: "07:00", options: { database: db } }] });
  assert.equal((await fetchHandler(new Request("https://w.example/status"), e, jobs)).status, 404);
  const s = await (await fetchHandler(new Request("https://w.example/status?key=k"), e, jobs)).json();
  assert.equal(s.jobs.titles.mode, "live");
  assert.match(await (await fetchHandler(new Request("https://w.example/run?key=k&job=titles&dry=1"), e, jobs)).text(), /PREVIEW/);
  setTimezone("America/New_York");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
