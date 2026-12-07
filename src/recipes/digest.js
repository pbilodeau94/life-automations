// digest: a weekly (or daily) review page built from your databases: what you finished,
// read, watched, logged, and what is coming up. Re-running refreshes only its own sections;
// anything you write on the page stays.
//
// options:
//   database   where the digest page lives (a journal works well)
//   props      { title: "Name", date: "Date" }
//   title      page title; {date} becomes the period's first day (default "Week of {date}")
//   period     "week" (Monday to Sunday, default) or "day"
//   extra      optional properties for the page, e.g. { Type: "Review" }
//   sections   [{ heading, database, date: "Date", range: "past" | "next", filter, label, details }]
//              range past = the period just ended (default), next = the period ahead
//              label = property shown as the bullet (default title); details = more properties after a dash
//              filter = extra Notion filter, e.g. { property: "Status", status: { equals: "Done" } }
import { addDays, localToday, plain, rich, weekday } from "../core/lib.js";
import { schemaOf, prop, titleProp, val } from "../core/schema.js";

const h1 = (t) => ({ object: "block", type: "heading_1", heading_1: { rich_text: rich(t) } });
const li = (t) => ({ object: "block", type: "bulleted_list_item", bulleted_list_item: { rich_text: rich(t) } });
const fmt = (v) => (Array.isArray(v) ? v.join(", ") : typeof v === "string" && /^\d{4}-\d\d-\d\d/.test(v) ? v.slice(0, 10) : v);

export function periods(o, today = localToday()) {
  if (o.period === "day") return { past: [addDays(today, -1), today], next: [today, addDays(today, 1)], start: addDays(today, -1) };
  const mon = addDays(today, -((weekday(today) + 6) % 7));
  return { past: [addDays(mon, -7), mon], next: [mon, addDays(mon, 7)], start: addDays(mon, -7) };
}

export async function run(ctx, o) {
  const { notion, log } = ctx;
  if (!notion) throw new Error("needs NOTION_TOKEN");
  const P = { title: "Name", date: "Date", ...(o.props || {}) };
  const per = periods(o);
  const out = [];
  for (const s of o.sections || []) {
    const [from, to] = per[s.range === "next" ? "next" : "past"];
    const sch = await schemaOf(notion, s.database), date = s.date || "Date", label = s.label || titleProp(sch);
    const and = [{ property: date, date: { on_or_after: from } }, { property: date, date: { before: to } }];
    if (s.filter) and.push(s.filter);
    const rows = await notion.queryDatabase(s.database, { and }, [{ property: date, direction: "ascending" }]);
    const bullets = rows.map((r) => { const d = (s.details || []).map((k) => fmt(val(r, k))).filter((x) => x !== null && x !== "" && x !== undefined); return `${val(r, label) || "Untitled"}${d.length ? " - " + d.join(", ") : ""}`; });
    out.push({ heading: s.heading, bullets: bullets.length ? bullets.slice(0, 40) : ["Nothing"] });
  }
  const schema = await schemaOf(notion, o.database);
  const title = (o.title || "Week of {date}").replace("{date}", per.start);
  const [page] = await notion.queryDatabase(o.database, { and: [{ property: P.title, title: { equals: title } }] });
  const blocks = out.flatMap((s) => [h1(s.heading), ...s.bullets.map(li)]);
  if (!page) {
    const props = { [P.title]: prop(schema, P.title, title) };
    if (schema[P.date]) props[P.date] = prop(schema, P.date, per.start);
    for (const [k, v] of Object.entries(o.extra || {})) props[k] = prop(schema, k, v);
    await notion.createPage(o.database, props, { children: blocks });
    log(`DIGEST: made "${title}" with ${out.length} sections`);
    return 0;
  }
  // refresh: remove our old sections (a heading we own and the bullets under it), keep the rest
  const owned = new Set(out.map((s) => s.heading));
  let mine = false, removed = 0;
  for (const b of await notion.getBlockChildren(page.id)) {
    if (b.type === "heading_1") mine = owned.has(plain(b.heading_1.rich_text).trim());
    else if (b.type.startsWith("heading_")) mine = false;
    if (mine && (b.type === "heading_1" || b.type === "bulleted_list_item")) { await notion.deleteBlock(b.id); removed++; }
  }
  await notion.appendBlockChildren(page.id, blocks);
  log(`DIGEST: refreshed "${title}" (${removed} old blocks replaced, ${out.length} sections)`);
  return 0;
}
