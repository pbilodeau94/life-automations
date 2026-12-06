// Quarterly wine report: "Wine Report YYYY QN" under the Wine Cellar page.
// Runs on the first morning of each quarter, on the quarter that just ended,
// from the Consumed/Notes exports wine-cellar keeps fresh in KV.
// Never writes database rows. An existing page is rebuilt only if every block
// on it was written by this integration. The "This quarter" view filter cannot
// be changed over REST, so a Todoist task reminds you to retarget it.
import { ctGet, nyToday, parseCsv, plain, rich, Todoist } from "../lib.js";
import { NOTION } from "../config.js";

const WINE_CELLAR_PAGE = NOTION.WINE_PAGE;
const WINE_LOG_DB = NOTION.WINE_LOG_DB;
const ICON = { type: "emoji", emoji: "🍷" };
const MAX_EXPORT_AGE_H = 48;
const OPENED = new Set(["Drank", "Tasted", "Restaurant"]);
const NV = new Set(["1001", "1000", "0", ""]);
const MAX_TABLE_ROWS = 98;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function prevQuarter(today) {
  const y = +today.slice(0, 4), m = +today.slice(5, 7), q = Math.floor((m - 1) / 3) + 1;
  return q === 1 ? [y - 1, 4] : [y, q - 1];
}
const nextQuarter = (y, q) => (q === 4 ? [y + 1, 1] : [y, q + 1]);
const label = (y, q) => `${y} Q${q}`;
const pageTitle = (y, q) => "Wine Report " + label(y, q);
const numOrNull = (s) => { const v = parseFloat(s); return Number.isFinite(v) ? v : null; };

function counter(xs) { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) || 0) + 1); return m; }
const top = (m, n = 5) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, count]) => ({ name, count }));
function median(xs) { const s = [...xs].sort((a, b) => a - b), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; }
const r2 = (x) => Math.round(x * 100) / 100;

export function report(consumed, notesRows, year, q, sourceModified, today) {
  const ratings = new Map();
  for (const r of notesRows || []) ratings.set(r.iWine, [numOrNull(r.Rating), (r.TastingNotes || "").trim()]);
  const rows = [];
  for (const r of consumed) {
    if (r.ConsumedYear !== String(year) || r.ConsumedQuarter !== `Q${q}`) continue;
    const vint = (r.Vintage || "").trim();
    const [rating, noteTxt] = ratings.get(r.iWine) || [null, ""];
    const [m, d, y] = (r.Consumed || "").split("/");
    rows.push({
      date: `${String(+y).padStart(4, "0")}-${String(+m).padStart(2, "0")}-${String(+d).padStart(2, "0")}`,
      name: (r.Wine || "").trim(), vintage: NV.has(vint) ? "NV" : vint, how: (r.ShortType || "").trim(),
      color: (r.Color || "").trim(), style: (r.Category || "").trim(), varietal: (r.MasterVarietal || "").trim(),
      region: (r.Region || "").trim(), country: (r.Country || "").trim(), value: numOrNull(r.Value) || 0, rating,
      note: (r.ConsumptionNote || "").trim() || noteTxt,
    });
  }
  rows.sort((a, b) => cmp(a.date, b.date));
  const opened = rows.filter((r) => OPENED.has(r.how)), gifted = rows.filter((r) => r.how === "Gifted");
  const values = opened.map((r) => r.value).filter(Boolean);
  const rated = opened.filter((r) => r.rating !== null);
  const seen = counter(opened.map((r) => r.name + "\u0001" + r.vintage));
  let priciest = null;
  if (values.length) for (const r of opened) if (!priciest || r.value > priciest.value) priciest = r;
  return {
    quarter: label(year, q), generated: today, source_modified: sourceModified,
    totals: {
      bottles_opened: opened.length, distinct_wines: seen.size, gifted: gifted.length,
      value_opened: r2(values.reduce((a, b) => a + b, 0)), median_bottle_value: values.length ? r2(median(values)) : null,
      priciest: priciest ? priciest.name : null, priciest_value: values.length ? r2(Math.max(...values)) : null,
    },
    breakdown: {
      how: Object.fromEntries(counter(rows.map((r) => r.how))), color: Object.fromEntries(counter(opened.map((r) => r.color))),
      style: Object.fromEntries(counter(opened.map((r) => r.style))), country: top(counter(opened.map((r) => r.country))),
      region: top(counter(opened.map((r) => r.region))), varietal: top(counter(opened.map((r) => r.varietal))),
    },
    rated: [...rated].sort((a, b) => b.rating - a.rating), notes: opened.filter((r) => r.note),
    repeats: [...seen].filter(([, v]) => v > 1).map(([k, v]) => { const [name, vintage] = k.split("\u0001"); return { name, vintage, times: v }; }),
    opened, gifted_list: gifted,
  };
}

// ---------------------------------------------------------------- formatting
const fmt = (v, d) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const money = (v) => (!v ? "" : Number.isInteger(v) ? "$" + fmt(v, 0) : "$" + fmt(v, 2));
const round10 = (v) => "$" + fmt(Math.round(v / 10) * 10, 0);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;
const shortDate = (iso) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]}`;
const wineLabel = (r) => `${r.name || ""} ${(r.vintage || "").trim()}`.trim();
const score = (v) => String(v);
const howPhrase = (how, n) => (how === "Restaurant" ? (n === 1 ? "1 at a restaurant" : `${n} at restaurants`) : `${n} ${how.toLowerCase()}`);
const pairs = (v) => (Array.isArray(v) ? v.map((d) => [d.name, d.count]) : Object.entries(v || {}));
const countsLine = (ps) => ps.map(([n, c]) => `${n || "Unspecified"} ${c}`).join(", ");

const rt = (text, bold) => { const out = rich(text); if (bold) for (const r of out) r.annotations = { bold: true }; return out; };
const para = (t) => ({ object: "block", type: "paragraph", paragraph: { rich_text: rt(t) } });
const heading = (t) => ({ object: "block", type: "heading_2", heading_2: { rich_text: rt(t) } });
const bullet = (t) => ({ object: "block", type: "bulleted_list_item", bulleted_list_item: { rich_text: rt(t) } });
const quote = (t, body) => ({ object: "block", type: "quote", quote: { rich_text: [...rt(t, true), ...rt("\n" + body)] } });
const divider = () => ({ object: "block", type: "divider", divider: {} });
function table(header, rows) {
  const row = (cells) => ({ object: "block", type: "table_row", table_row: { cells: cells.map((c) => (c ? rt(c) : [])) } });
  return { object: "block", type: "table", table: { table_width: header.length, has_column_header: true, has_row_header: false, children: [row(header), ...rows.map(row)] } };
}

export function openingSentence(data) {
  const t = data.totals, n = t.bottles_opened || 0;
  if (n === 0) return t.gifted ? "No bottles were opened this quarter." : "Nothing was logged this quarter.";
  const how = Object.entries(data.breakdown.how || {}).filter(([k, v]) => OPENED.has(k) && v);
  const parts = [];
  let first = `I opened ${plural(n, "bottle")} this quarter`;
  if (how.length) first += ` (${how.map(([k, v]) => howPhrase(k, v)).join(", ")})`;
  if (t.distinct_wines) first += ` across ${plural(t.distinct_wines, "wine")}`;
  parts.push(first + ".");
  const countries = pairs(data.breakdown.country).filter(([c]) => c);
  if (countries.length === 1) parts.push(`All of them came from ${countries[0][0]}.`);
  else if (countries.length >= 2) parts.push(`Most came from ${countries[0][0]} (${countries[0][1]}), then ${countries[1][0]} (${countries[1][1]}).`);
  if (t.value_opened) {
    let s = `Together they were worth about ${round10(t.value_opened)}`;
    const extra = [];
    if (t.median_bottle_value) extra.push(`a median bottle of ${money(t.median_bottle_value)}`);
    if (t.priciest && t.priciest_value) extra.push(`${t.priciest} the priciest at ${money(t.priciest_value)}`);
    if (extra.length) s += ", with " + extra.join(" and ");
    parts.push(s + ".");
  }
  return parts.join(" ");
}

const MONEY = String.raw`\$\d{1,3}(?:,\d{3})*(?:\.\d\d)?`;
export function parsePrevious(blocks) {
  let bottles = null, value = null;
  const paras = blocks.filter((b) => b.type === "paragraph");
  if (paras.length) {
    const first = plain(paras[0].paragraph.rich_text);
    const m = first.match(/\bI opened (\d+) bottles?\b/);
    if (m) { bottles = +m[1]; const v = first.match(new RegExp(`\\bworth about (${MONEY})`)); value = v ? v[1] : null; }
  }
  for (const b of blocks) {
    if (b.type !== "bulleted_list_item") continue;
    const text = plain(b.bulleted_list_item.rich_text).trim();
    let m = text.match(/^(\d+) bottles? opened\b/);
    if (m && bottles === null) bottles = +m[1];
    m = text.match(new RegExp(`^(${MONEY}) total value\\b`));
    if (m && value === null) value = m[1];
  }
  return bottles === null ? null : [bottles, value];
}

export function buildBlocks(data, prev) {
  const t = data.totals, bd = data.breakdown;
  const blocks = [para(openingSentence(data))];
  const opened = [...(data.opened || [])].sort((a, b) => cmp(a.date, b.date));
  const gifted = data.gifted_list || [];
  if (prev && opened.length) blocks.push(para(`Last quarter, ${prev[0]}, came to ${plural(prev[1][0], "bottle")} opened${prev[1][1] ? " worth " + prev[1][1] : ""}.`));
  if (opened.length) {
    blocks.push(heading("What I tried"));
    const header = ["Date", "Wine", "Vintage", "How", "Region", "Value"];
    const rows = opened.map((r) => [shortDate(r.date), r.name, r.vintage || "", r.how || "", r.region || "", money(r.value)]);
    for (let i = 0; i < rows.length; i += MAX_TABLE_ROWS) blocks.push(table(header, rows.slice(i, i + MAX_TABLE_ROWS)));
    blocks.push(para("Value is blank where CellarTracker records none."));
    blocks.push(heading("Rated"));
    const rated = data.rated || [];
    if (rated.length) for (const r of rated) blocks.push(bullet(`${wineLabel(r)}: ${score(r.rating)}/100.${r.note ? " " + r.note : ""}`));
    else { const k = (data.notes || []).length; blocks.push(para(`Nothing was rated this quarter; ${k === 1 ? "1 bottle has a note" : `${k} bottles have notes`}.`)); }
    const unrated = (data.notes || []).filter((r) => r.rating === null && r.note);
    blocks.push(heading("Notes"));
    if (unrated.length) { blocks.push(para("Quoted exactly as written on CellarTracker.")); for (const r of unrated) blocks.push(quote(`${wineLabel(r)}, ${shortDate(r.date)}`, r.note)); }
    else blocks.push(para("No unscored notes this quarter."));
    blocks.push(heading("The shape of the quarter"));
    blocks.push(bullet(`${plural(t.bottles_opened, "bottle")} opened, ${plural(t.distinct_wines || 0, "distinct wine")}`));
    if (t.value_opened) blocks.push(bullet(`${money(t.value_opened)} total value${t.median_bottle_value ? ", median " + money(t.median_bottle_value) : ""}`));
    if (t.priciest && t.priciest_value) blocks.push(bullet(`Priciest: ${t.priciest}, ${money(t.priciest_value)}`));
    for (const [ttl, key] of [["Colour", "color"], ["Style", "style"], ["Country", "country"], ["Region", "region"], ["Varietal", "varietal"]]) {
      const ps = pairs(bd[key]);
      if (ps.length) blocks.push(bullet(`${ttl}: ${countsLine(ps)}`));
    }
    for (const r of data.repeats || []) blocks.push(bullet(`Opened ${r.times === 2 ? "twice" : r.times + " times"}: ${wineLabel(r)}`));
  }
  if (gifted.length) { blocks.push(heading("Gifted")); for (const r of gifted) blocks.push(bullet(`${wineLabel(r)}, ${shortDate(r.date)}${r.value ? ", " + money(r.value) : ""}`)); }
  blocks.push(divider());
  blocks.push(para(`From CellarTracker, exported ${data.source_modified.slice(0, 16).replace("T", " ")}. CellarTracker is the source of truth.`));
  return blocks;
}
function chunkBlocks(blocks, limit = 100) {
  const chunks = [];
  let cur = [], size = 0;
  for (const b of blocks) {
    const w = 1 + (((b[b.type] || {}).children) || []).length;
    if (cur.length && size + w > limit) { chunks.push(cur); cur = []; size = 0; }
    cur.push(b); size += w;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

async function findChildPage(nc, title) {
  for (const b of await nc.getBlockChildren(WINE_CELLAR_PAGE)) if (b.type === "child_page" && b.child_page.title === title) return b.id;
  return null;
}

/** Run on the first day of a quarter only, unless forced (manual /run). */
export function isQuarterStart(today) { return /^\d{4}-(01|04|07|10)-01$/.test(today); }

export async function run({ env, nc, log, dryRun, force }) {
  const today = nyToday();
  if (!isQuarterStart(today) && !force) { log("WINE QUARTER REPORT: not the first day of a quarter, nothing to do"); return 0; }
  const [year, q] = prevQuarter(today);
  const qlabel = label(year, q), title = pageTitle(year, q);
  const consumed = await ctGet(env, "Consumed");
  if (!consumed) { log("WINE QUARTER REPORT FAILED: no Consumed export in KV (wine-cellar keeps it)"); return 1; }
  log(`CellarTracker Consumed export is ${consumed.ageH.toFixed(1)} h old`);
  if (consumed.ageH > MAX_EXPORT_AGE_H) { log(`WINE QUARTER REPORT FAILED: CellarTracker export is ${Math.round(consumed.ageH)} h old (limit ${MAX_EXPORT_AGE_H} h)`); return 1; }
  const notes = await ctGet(env, "Notes");
  const data = report(parseCsv(consumed.text), notes ? parseCsv(notes.text) : [], year, q, consumed.at, today);
  if (!data.opened.length && !data.gifted_list.length) log(`warning: no consumption records for ${qlabel}`);

  let pageId = await findChildPage(nc, title);
  const [py, pq] = q === 1 ? [year - 1, 4] : [year, q - 1];
  let prev = null;
  const prevId = await findChildPage(nc, pageTitle(py, pq));
  if (prevId) { const parsed = parsePrevious(await nc.getBlockChildren(prevId)); if (parsed) prev = [label(py, pq), parsed]; else log(`previous report ${pageTitle(py, pq)} found but its numbers did not parse; comparison left out`); }
  const blocks = buildBlocks(data, prev);
  if (pageId) {
    log(`existing page ${pageId} for ${title}`);
    const bot = (await nc.request("GET", "/users/me")).id;
    const children = await nc.getBlockChildren(pageId);
    const foreign = children.filter((c) => (c.last_edited_by || {}).id !== bot);
    if (foreign.length) { log(`WINE QUARTER REPORT SKIPPED: page ${pageId} has ${foreign.length} blocks last edited by someone other than the integration, so it was not wiped`); return 1; }
    for (const c of children) await nc.deleteBlock(c.id);
    for (const ch of chunkBlocks(blocks)) await nc.write("append blocks to", "PATCH", `/blocks/${pageId}/children`, { children: ch });
  } else {
    const chunks = chunkBlocks(blocks);
    const page = await nc.write("create page under Wine Cellar", "POST", "/pages", { parent: { page_id: WINE_CELLAR_PAGE }, properties: { title: { title: rt(title) } }, icon: ICON, children: chunks[0] }, { id: null });
    pageId = page.id;
    for (const ch of chunks.slice(1)) await nc.write("append blocks to", "PATCH", `/blocks/${pageId || "<new page>"}/children`, { children: ch });
  }
  const [ny, nq] = nextQuarter(year, q);
  const newLabel = label(ny, nq);
  const db = await nc.retrieveDatabase(WINE_LOG_DB);
  const prop = db.properties.Quarter || {};
  if (prop.type === "select" && !(prop.select.options || []).some((o) => o.name === newLabel)) {
    const options = (prop.select.options || []).map((o) => Object.fromEntries(["id", "name", "color"].filter((k) => k in o).map((k) => [k, o[k]])));
    options.push({ name: newLabel });
    await nc.write(`add Quarter option ${newLabel} to Wine Log`, "PATCH", `/databases/${WINE_LOG_DB}`, { properties: { Quarter: { select: { options } } } });
  }
  const msg = `Set the Wine Log "This quarter" view filter to Quarter = ${newLabel}`;
  log("VIEW RETARGET NEEDED: " + msg);
  const tc = new Todoist(env.TODOIST_TOKEN, { dryRun, log });
  await tc.addTask(msg, { due_string: "today" });
  log(`WINE QUARTER REPORT: ${qlabel}, ${data.totals.bottles_opened} bottles opened, page ${pageId || "(dry run)"}`);
  return 0;
}
