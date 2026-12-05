// Name untitled Daily Journal entries after their date ("Friday, December 5, 2026").
import { addDays, fromProp, localDate, nyToday, toProp } from "../lib.js";
import { NOTION } from "../config.js";

const JOURNAL_DB = NOTION.JOURNAL_DB;
const LOOKBACK_DAYS = 60;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const isUntitled = (n) => ["", "untitled"].includes((n || "").trim().toLowerCase());
export function titleFor(d) {
  const wd = new Date(d + "T12:00:00Z").getUTCDay();
  return `${DAYS[wd]}, ${MONTHS[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}, ${d.slice(0, 4)}`;
}

export async function run({ nc, log }) {
  const since = addDays(nyToday(), -LOOKBACK_DAYS);
  const pages = await nc.queryDatabase(JOURNAL_DB, {
    and: [
      { property: "Type", select: { equals: "Daily" } },
      { or: [{ property: "Name", title: { is_empty: true } }, { timestamp: "created_time", created_time: { on_or_after: since } }] },
    ],
  }, [{ property: "Date", direction: "descending" }]);
  const actions = [], namedDates = {};
  for (const p of pages) {
    const name = fromProp(p.properties.Name);
    const dateStart = fromProp(p.properties.Date);
    const created = p.created_time || fromProp(p.properties.Created);
    if (!isUntitled(name)) {
      const d = localDate(dateStart);
      if (d) namedDates[d] = (namedDates[d] || 0) + 1;
      continue;
    }
    let fill = null;
    let d = localDate(dateStart);
    if (!d) {
      d = localDate(created);
      if (!d) continue;
      fill = d;
    }
    actions.push({ id: p.id, date: d, title: titleFor(d), fill });
  }
  const perDate = {};
  for (const a of actions) perDate[a.date] = (perDate[a.date] || 0) + 1;
  const notes = Object.keys(perDate).sort().filter((d) => perDate[d] + (namedDates[d] || 0) >= 2)
    .map((d) => `NOTE: ${perDate[d] + (namedDates[d] || 0)} Daily entries share ${titleFor(d)}`);
  const named = [];
  let filled = 0, failed = 0;
  for (const a of actions) {
    const props = { Name: toProp("title", a.title) };
    if (a.fill) props.Date = toProp("date", a.fill);
    try { await nc.updatePage(a.id, props); } catch (e) { failed++; log(`write failed for ${a.id}: ${e.message}`); continue; }
    named.push(a.title);
    if (a.fill) filled++;
  }
  for (const n of notes) log(n);
  log(named.length ? `JOURNAL AUTOTITLE: ${named.length} named (${named.join(", ")}), ${filled} dates filled` : "JOURNAL AUTOTITLE: nothing to name");
  return failed ? 1 : 0;
}
