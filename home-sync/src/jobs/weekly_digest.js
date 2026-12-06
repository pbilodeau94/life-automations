// Sunday "Week in review" page in the Journal: wines opened and tastings, books finished
// and in progress, movies watched, and the coming week's calendar events. Re-running
// refreshes its own sections and leaves anything you wrote on the page alone.
import { addDays, dateRange, nyToday, pageValue, plain, rich, toProp, weekday } from "../lib.js";
import { NOTION } from "../config.js";

const JOURNAL_DB = NOTION.JOURNAL_DB;
const WINE_DB = NOTION.WINE_LOG_DB;
const TASTINGS_DB = NOTION.TASTINGS_DB;
const READING_DB = NOTION.READING_DB;
const MOVIES_DB = NOTION.MOVIES_DB;
const CALENDAR_DB = NOTION.CALENDAR_DB;
const configured = (id) => id && !id.startsWith("REPLACE_WITH");
const SECTION_ORDER = ["Food and wine", "Reading and watching", "Week ahead"];
const OWNED = ["Health", ...SECTION_ORDER];
const MAX_BULLETS = 25;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const shortDate = (d) => `${MONTHS[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`;
const fmtNumber = (v) => String(v);
function fmtTime(h, m) { return `${h % 12 || 12}:${String(m).padStart(2, "0")}${h < 12 ? "am" : "pm"}`; }

function eventBullets(events) {
  const rows = [];
  for (const e of events) {
    const s = e.start;
    if (!s) continue;
    const d = s.slice(0, 10);
    const timed = s.length > 10 && !e.all_day;
    const key = timed ? s.slice(0, 16) : d + "T00:00";
    const label = DAYS[weekday(d)] + (timed ? " " + fmtTime(+s.slice(11, 13), +s.slice(14, 16)) : "");
    rows.push([key, `${label}: ${e.name}`]);
  }
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return rows.map((r) => r[1]);
}
function capBullets(sections) {
  const events = sections["Week ahead"] || [];
  const others = Object.entries(sections).filter(([k]) => k !== "Week ahead").reduce((a, [, v]) => a + v.length, 0);
  const room = MAX_BULLETS - others;
  if (events.length <= room) return sections;
  const keep = Math.max(room - 1, 0);
  return { ...sections, "Week ahead": [...events.slice(0, keep), `${events.length - keep} more events this week`] };
}
const headingBlock = (t) => ({ object: "block", type: "heading_1", heading_1: { rich_text: [{ type: "text", text: { content: t } }] } });
const bulletBlock = (t) => ({ object: "block", type: "bulleted_list_item", bulleted_list_item: { rich_text: rich(t) } });
const sectionBlocks = (name, bullets) => [headingBlock(name), ...bullets.map(bulletBlock)];
const bodyBlocks = (sections) => SECTION_ORDER.flatMap((n) => (sections[n] ? sectionBlocks(n, sections[n]) : []));
const blockText = (b) => plain(((b[b.type] || {}).rich_text) || []);

function planRerun(children, sections) {
  const del = [], inserts = [], heads = {};
  let current = null, lastOwned = null;
  for (const b of children) {
    if (b.type === "heading_1") {
      const name = blockText(b).trim();
      current = OWNED.includes(name) ? name : null;
      if (current) {
        heads[current] = b.id;
        lastOwned = b.id;
        if (!sections[current]) del.push(b.id);
      }
      continue;
    }
    if (current) { del.push(b.id); lastOwned = b.id; }
  }
  const missing = [];
  for (const name of SECTION_ORDER) {
    const bullets = sections[name];
    if (!bullets) continue;
    if (heads[name]) inserts.push([heads[name], bullets.map(bulletBlock)]);
    else missing.push(...sectionBlocks(name, bullets));
  }
  if (missing.length) inserts.push([lastOwned, missing]);
  return [del, inserts];
}
function isGhost(p, titleProp) {
  if (p.archived || p.in_trash) return true;
  if (!(titleProp in p.properties)) return true;
  return !(pageValue(p, titleProp) || "").trim();
}
const between = (prop, a, b) => [{ property: prop, date: { on_or_after: a } }, { property: prop, date: { on_or_before: b } }];
const byProp = (prop) => (a, b) => { const x = pageValue(a, prop) || "", y = pageValue(b, prop) || ""; return x < y ? -1 : x > y ? 1 : 0; };

export async function run({ nc, log, dryRun }) {
  const today = nyToday();
  const start = addDays(today, -((weekday(today) + 6) % 7));
  const title = `Week in review: ${shortDate(start)} to ${shortDate(today)}`;
  const rows = async (label, db, tp, filter) => {
    const out = [];
    for (const p of await nc.queryDatabase(db, filter)) {
      if (isGhost(p, tp)) { log(`GHOST ROW skipped: ${label} ${p.id}`); continue; }
      out.push(p);
    }
    return out;
  };
  const wines = !configured(WINE_DB) ? [] : (await rows("Wine Log", WINE_DB, "Name", { and: between("Date", start, today) })).sort(byProp("Date"))
    .map((p) => ({ name: pageValue(p, "Name").trim(), score: pageValue(p, "My Score") }));
  const tastings = !configured(TASTINGS_DB) ? [] : (await rows("Tastings", TASTINGS_DB, "Name", { and: between("Date", start, today) })).sort(byProp("Date"))
    .map((p) => ({ name: pageValue(p, "Name").trim(), rating: pageValue(p, "Rating") }));
  const finished = (await rows("Reading List", READING_DB, "Title", { and: [{ property: "Status", select: { equals: "Finished" } }, ...between("Date Finished", start, today)] }))
    .map((p) => pageValue(p, "Title").trim()).sort();
  const reading = (await rows("Reading List", READING_DB, "Title", { property: "Status", select: { equals: "Currently Reading" } }))
    .map((p) => pageValue(p, "Title").trim()).sort();
  const movies = (await rows("Movies", MOVIES_DB, "Title", { and: [{ property: "Status", select: { equals: "Watched" } }, ...between("Watch Date", start, today)] }))
    .sort(byProp("Watch Date")).map((p) => pageValue(p, "Title").trim());
  const last = addDays(today, 7);
  const events = [];
  for (const p of !configured(CALENDAR_DB) ? [] : await rows("Calendar", CALENDAR_DB, "Name", { and: between("Date", today, last) })) {
    if (pageValue(p, "Status") === "Removed from Calendar") continue;
    const [s] = dateRange(p.properties.Date);
    if (!s) continue;
    const d = s.slice(0, 10);
    if (!(today < d && d <= last)) continue;
    events.push({ name: pageValue(p, "Name").trim(), start: s, all_day: pageValue(p, "All Day") });
  }
  let sections = {
    "Food and wine": [
      ...wines.map((w) => `Opened: ${w.name}` + (w.score !== null && w.score !== undefined ? ` (${fmtNumber(w.score)})` : "")),
      ...tastings.map((t) => t.name + (t.rating ? ` (${t.rating})` : "")),
    ],
    "Reading and watching": [...finished.map((t) => `Finished: ${t}`), ...reading.map((t) => `Currently reading: ${t}`), ...movies.map((t) => `Watched: ${t}`)],
    "Week ahead": eventBullets(events),
  };
  sections = capBullets(Object.fromEntries(Object.entries(sections).filter(([, v]) => v.length)));
  if (dryRun) for (const n of SECTION_ORDER) for (const b of sections[n] || []) log(`  ${n} | ${b}`);

  let found = await nc.queryDatabase(JOURNAL_DB, { property: "Name", title: { equals: title } });
  found = found.filter((p) => !(p.archived || p.in_trash));
  let pageId;
  if (!found.length) {
    const res = await nc.createPage(JOURNAL_DB, { Name: toProp("title", title), Type: toProp("select", "Note"), Date: toProp("date", today) }, { children: bodyBlocks(sections) });
    pageId = res.id || "dry-run";
  } else {
    const page = found[0];
    if (found.length > 1) log(`${found.length} Journal rows titled ${title}; refreshing the first, ${page.id}`);
    const [del, inserts] = planRerun(await nc.getBlockChildren(page.id), sections);
    for (const id of del) await nc.deleteBlock(id);
    for (const [after, blocks] of inserts) await nc.appendBlockChildren(page.id, blocks, after);
    log(`re-run: refreshed ${Object.keys(sections).length} sections on the existing row (${del.length} blocks removed)`);
    pageId = page.id + (dryRun ? " (dry run)" : "");
  }
  log(`WEEKLY DIGEST WRITTEN: ${Object.keys(sections).length} sections, page ${pageId}`);
  return 0;
}
