// Daily Yearly Goals refresh on a Notion page. Rewrites only two kinds of line, and
// nothing else on the page:
//  - under a heading containing "dashboard", one bar per area: "Career: ▰▰▰▱▱ 60% (auto ...)",
//    from the to-dos checked under that area's heading (plus trips and books, see below);
//  - any line containing "Auto count:", with the text after it replaced by a live count:
//    want-to-buy total, trips taken/booked this year, books finished, movies watched.
import { dateRange, nyToday, pageValue, plain } from "../lib.js";
import { NOTION, BOOK_GOAL, GOAL_SECTIONS } from "../config.js";

const PAGE_ID = NOTION.GOALS_PAGE;
const BUY_DB = NOTION.BUY_DB;
const TRAVEL_DB = NOTION.TRAVEL_DB;
const READING_DB = NOTION.READING_DB;
const MOVIES_DB = NOTION.MOVIES_DB;
const SECTIONS = GOAL_SECTIONS;
const FULL = "▰", EMPTY = "▱";
const MARK = "Auto count:";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const bar = (f, total) => { f = Math.max(0, Math.min(f, total)); return FULL.repeat(f) + EMPTY.repeat(total - f); };
const percent = (u) => (u.length ? Math.floor((100 * u.reduce((a, b) => a + b, 0)) / u.length + 0.5) : 0);
const money = (x) => x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function dashboardLine(section, units, today) {
  const pct = percent(units);
  return `${section}: ${bar(Math.floor(pct / 20 + 0.5), 5)} ${pct}% (auto, updated ${today})`;
}
const sectionOf = (h) => SECTIONS.find((s) => (h || "").toLowerCase().includes(s.toLowerCase())) || null;
function statKind(prefix, section) {
  if (section === "Finances") return "buy";
  if (section === "Relationships") return "travel";
  const t = (prefix || "").toLowerCase();
  if (!section && (t.includes("trip") || t.includes("travel"))) return "travel";
  if (t.includes("movie")) return "movies";
  if (t.includes("books") || t.includes("reading")) return "books";
  if (!section && (t.includes("buy") || t.includes("wishlist"))) return "buy";
  return null;
}
const cityOf = (places, name) => ((places || "").trim() || (name || "").trim()).split(",")[0].trim();

function travelStats(trips, today) {
  const year = +today.slice(0, 4);
  let taken = 0;
  const ahead = [];
  for (const t of trips) {
    const start = (t.start || "").slice(0, 10);
    if (!start || +start.slice(0, 4) !== year) continue;
    const end = (t.end || start).slice(0, 10);
    if (t.status === "Past" || (t.status === "Booked" && end < today)) taken++;
    else if (t.status === "Booked" && start >= today) ahead.push([start, `${cityOf(t.places, t.name)} ${MONTHS[+start.slice(5, 7) - 1]}`]);
  }
  ahead.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1));
  return [taken, ahead.map((a) => a[1])];
}
function statText(kind, data, today) {
  const year = today.slice(0, 4);
  if (kind === "buy") return `${MARK} ${data[0]} items, $${money(data[1])} planned (updated ${today})`;
  if (kind === "travel") {
    const [taken, ahead] = data;
    let s = `${MARK} ${FULL.repeat(taken)}${EMPTY.repeat(ahead.length)} ${taken} of ${taken + ahead.length} ${year} trips taken, ${ahead.length} booked ahead`;
    if (ahead.length) s += ` (${ahead.join(", ")})`;
    return s + ` (updated ${today})`;
  }
  if (kind === "books") return `${MARK} ${bar(Math.min(data, BOOK_GOAL), BOOK_GOAL)} ${data} of ${BOOK_GOAL} finished in ${year} (updated ${today})`;
  if (kind === "movies") return `${MARK} ${data} movies logged in ${year} so far (updated ${today})`;
  throw new Error(kind);
}
function cleanSegment(seg) {
  const out = { type: seg.type, [seg.type]: seg[seg.type] };
  if (seg.annotations) out.annotations = seg.annotations;
  return out;
}
function replaceAfterMark(richText, tail) {
  const out = [];
  for (const seg of richText) {
    const text = seg.plain_text || "";
    const at = text.indexOf(MARK);
    if (at === -1) { out.push(cleanSegment(seg)); continue; }
    if (at > 0) {
      if (seg.type !== "text") return null;
      const head = cleanSegment(seg);
      head.text = { ...head.text, content: text.slice(0, at) };
      out.push(head);
    }
    out.push({ type: "text", text: { content: tail } });
    return out;
  }
  return null;
}
function sectionUnits(todos, section, trips, books) {
  const units = [];
  for (const [text, checked] of todos) {
    if (section === "Learning" && books !== null && text.toLowerCase().includes(`${BOOK_GOAL} books`)) continue;
    units.push(checked ? 1 : 0);
  }
  if (section === "Relationships" && trips) {
    const [taken, ahead] = trips;
    if (taken + ahead) units.push(taken / (taken + ahead));
  }
  if (section === "Learning" && books !== null) units.push(Math.min(books, BOOK_GOAL) / BOOK_GOAL);
  return units;
}
const yearFilter = (prop, y) => [{ property: prop, date: { on_or_after: `${y}-01-01` } }, { property: prop, date: { on_or_before: `${y}-12-31` } }];

export async function run({ nc, log }) {
  const today = nyToday();
  const year = today.slice(0, 4);
  const data = {};
  const queries = {
    buy: async () => { const rows = await nc.queryDatabase(BUY_DB); return [rows.length, rows.reduce((a, r) => a + (pageValue(r, "Price") || 0), 0)]; },
    travel: async () => {
      const rows = await nc.queryDatabase(TRAVEL_DB, { property: "Date", date: { is_not_empty: true } });
      return travelStats(rows.map((r) => { const [start, end] = dateRange(r.properties.Date); return { status: pageValue(r, "Status"), start, end, places: pageValue(r, "Places"), name: pageValue(r, "Name") }; }), today);
    },
    books: async () => (await nc.queryDatabase(READING_DB, { and: [{ property: "Status", select: { equals: "Finished" } }, ...yearFilter("Date Finished", year)] })).length,
    movies: async () => (await nc.queryDatabase(MOVIES_DB, { and: [{ property: "Status", select: { equals: "Watched" } }, ...yearFilter("Watch Date", year)] })).length,
  };
  for (const [name, fn] of Object.entries(queries)) {
    try { data[name] = await fn(); } catch (e) { data[name] = null; log(`QUERY FAILED: ${name} (${e.message})`); }
  }

  const blocks = [];
  let heading = "";
  const walk = async (id) => {
    for (const b of await nc.getBlockChildren(id)) {
      const t = b.type;
      if (t === "heading_1" || t === "heading_2" || t === "heading_3") heading = plain(b[t].rich_text);
      blocks.push([b, heading]);
      if (b.has_children && t !== "child_page" && t !== "child_database") await walk(b.id);
    }
  };
  await walk(PAGE_ID);

  const todos = Object.fromEntries(SECTIONS.map((s) => [s, []]));
  const bars = {}, stats = {};
  for (const [b, h] of blocks) {
    const t = b.type;
    const body = b[t] || {};
    const text = body && typeof body === "object" ? plain(body.rich_text) : "";
    const sec = sectionOf(h);
    if (t === "to_do" && sec) todos[sec].push([text, !!body.checked]);
    if (t === "bulleted_list_item" || t === "paragraph" || t === "numbered_list_item") {
      for (const s of SECTIONS) if (text.startsWith(s + ":") && h.toLowerCase().includes("dashboard")) bars[s] = b;
      if (text.includes(MARK)) {
        const kind = statKind(text.split(MARK)[0], sec);
        if (kind && !(kind in stats)) stats[kind] = b;
      }
    }
  }
  const trips = data.travel ? [data.travel[0], data.travel[1].length] : null;
  const books = data.books ?? null;
  const deps = { Relationships: "travel", Learning: "books" };
  const changes = [], summary = [];
  for (const s of SECTIONS) {
    const b = bars[s];
    if (!b) { log(`LINE NOT FOUND: ${s} dashboard bar`); continue; }
    if (deps[s] && data[deps[s]] === null) { log(`${s} bar left as is (its query did not return)`); continue; }
    const units = sectionUnits(todos[s], s, trips, books);
    const line = dashboardLine(s, units, today);
    summary.push(`${s} ${percent(units)}%`);
    changes.push([b, [{ type: "text", text: { content: line } }], s + " bar", plain(b[b.type].rich_text), line]);
  }
  for (const kind of ["buy", "travel", "books", "movies"]) {
    const b = stats[kind];
    if (!b) { log(`LINE NOT FOUND: ${kind} auto count`); continue; }
    if (data[kind] === null) continue;
    const r = b[b.type].rich_text;
    const tail = statText(kind, data[kind], today);
    const nr = replaceAfterMark(r, tail);
    if (!nr) { log(`LINE NOT FOUND: ${kind} auto count (mark is not in a plain text segment)`); continue; }
    const old = plain(r);
    changes.push([b, nr, kind + " stat", old.slice(old.indexOf(MARK)), tail]);
  }
  for (const [b, r, label, old, neu] of changes) {
    if (old === neu) { log(`${label}: unchanged`); continue; }
    await nc.updateBlock(b.id, { [b.type]: { rich_text: r } });
    log(`${label}: ${old} -> ${neu}`);
  }
  const buy = data.buy;
  log(["YEARLY GOALS: " + summary.join(", "),
    `buy ${buy ? `${buy[0]}/$${money(buy[1])}` : "n/a"}`,
    `trips ${trips ? `${trips[0]}/${trips[1]}` : "n/a"}`,
    `books ${books ?? "n/a"}`,
    `movies ${data.movies ?? "n/a"}`].join("; "));
  return 0;
}
