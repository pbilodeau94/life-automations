// template-planner: each week, add next week's rows to a Notion database from a template.
// Good for a training plan, chores, a meal rotation, weekly reviews: anything that repeats.
// It only adds. A row is left out when the week already has a row with the same title, so
// moving, renaming or deleting rows by hand is respected, and re-running adds nothing twice.
//
// options:
//   database   Notion database id
//   props      { title: "Name", date: "Date" }
//   week       [{ day: "mon", time: "17:00", title: "Lower body", properties: { Type: "Lift", Minutes: 45 } }, ...]
//              time is optional (an all-day row); properties are any other columns, by name
//   defaults   properties added to every row, e.g. { Status: "Planned" }
//   weeksAhead which week to fill: 1 = next week (default), 0 = this week
//   rules      optional list of swaps: [{ when: "env:EASY_WEEK", title: "Tempo", use: { title: "Easy ride" } }]
//              when the env value is "1", the row titled `title` is replaced by `use`
import { addDays, localOffset, localToday, weekday } from "../core/lib.js";
import { schemaOf, prop, val } from "../core/schema.js";

const DAY = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 };
export const mondayOf = (d) => addDays(d, -((weekday(d) + 6) % 7));

export async function run(ctx, o) {
  const { notion, log, state, force } = ctx;
  if (!notion) throw new Error("needs NOTION_TOKEN");
  const P = { title: "Name", date: "Date", ...(o.props || {}) };
  const mon = addDays(mondayOf(localToday()), 7 * (o.weeksAhead ?? 1)), next = addDays(mon, 7);
  if (!force && (await state.get(`planned:${mon}`))) { log(`week of ${mon} already planned (force=1 to run again)`); return 0; }
  const schema = await schemaOf(notion, o.database);
  const rows = await notion.queryDatabase(o.database, { and: [{ property: P.date, date: { on_or_after: mon } }, { property: P.date, date: { before: next } }] });
  const have = new Set(rows.map((r) => String(val(r, P.title) || "").trim().toLowerCase()));
  let added = 0, kept = 0, errors = 0;
  for (let item of o.week || []) {
    for (const r of o.rules || []) if (r.title === item.title && String(r.when) === "1") { log(`swap: ${item.title} -> ${r.use.title || item.title}`); item = { ...item, ...r.use, properties: { ...item.properties, ...(r.use.properties || {}) } }; }
    if (!(String(item.day).slice(0, 3).toLowerCase() in DAY)) throw new Error(`week item "${item.title}": day must be mon..sun`);
    const date = addDays(mon, DAY[String(item.day).slice(0, 3).toLowerCase()]);
    if (have.has(item.title.trim().toLowerCase())) { log(`keep: ${item.title} is already in the week`); kept++; continue; }
    const when = item.time ? `${date}T${item.time}:00${localOffset(date)}` : date;
    const props = { [P.title]: prop(schema, P.title, item.title), [P.date]: prop(schema, P.date, when) };
    for (const [k, v] of Object.entries({ ...(o.defaults || {}), ...(item.properties || {}) })) props[k] = prop(schema, k, v);
    try { await notion.createPage(o.database, props); added++; have.add(item.title.trim().toLowerCase()); log(`add: ${item.title} ${date}${item.time ? " " + item.time : ""}`); }
    catch (e) { errors++; log(`ERROR adding ${item.title}: ${e.message}`); }
  }
  if (!errors) await state.put(`planned:${mon}`, localToday());
  log(`TEMPLATE PLANNER: week of ${mon}: ${added} added, ${kept} already there`);
  return errors ? 1 : 0;
}
