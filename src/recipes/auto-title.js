// auto-title: give untitled rows a title made from their date ("Friday, December 5, 2026"),
// and fill an empty date from when the page was made. Handy for a journal or a log.
// Rows that already have a title are never renamed.
//
// options:
//   database   Notion database id
//   props      { title: "Name", date: "Date" }
//   filter     optional extra Notion filter, e.g. { property: "Type", select: { equals: "Daily" } }
//   format     "long" (Friday, December 5, 2026, default), "short" (Fri Dec 5) or "iso" (2026-12-05)
//   lookbackDays  only pages made in the last N days (default 60)
import { addDays, localDate, localToday } from "../core/lib.js";
import { schemaOf, prop, val } from "../core/schema.js";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function titleFor(d, format = "long") {
  const wd = new Date(d + "T12:00:00Z").getUTCDay(), m = +d.slice(5, 7) - 1, day = +d.slice(8, 10);
  if (format === "iso") return d;
  if (format === "short") return `${DAYS[wd].slice(0, 3)} ${MONTHS[m].slice(0, 3)} ${day}`;
  return `${DAYS[wd]}, ${MONTHS[m]} ${day}, ${d.slice(0, 4)}`;
}
const untitled = (n) => ["", "untitled"].includes(String(n || "").trim().toLowerCase());

export async function run(ctx, o) {
  const { notion, log } = ctx;
  if (!notion) throw new Error("needs NOTION_TOKEN");
  const P = { title: "Name", date: "Date", ...(o.props || {}) };
  const schema = await schemaOf(notion, o.database);
  const since = addDays(localToday(), -(o.lookbackDays ?? 60));
  const and = [{ property: P.title, title: { is_empty: true } }, { timestamp: "created_time", created_time: { on_or_after: since } }];
  if (o.filter) and.push(o.filter);
  const pages = await notion.queryDatabase(o.database, { and });
  const named = [];
  for (const p of pages) {
    if (!untitled(val(p, P.title))) continue;
    let d = localDate(val(p, P.date));
    const props = {};
    if (!d) { d = localDate(p.created_time); props[P.date] = prop(schema, P.date, d); }
    props[P.title] = prop(schema, P.title, titleFor(d, o.format));
    await notion.updatePage(p.id, props);
    named.push(titleFor(d, o.format));
  }
  log(named.length ? `AUTO TITLE: ${named.length} named (${named.join("; ")})` : "AUTO TITLE: nothing to name");
  return 0;
}
