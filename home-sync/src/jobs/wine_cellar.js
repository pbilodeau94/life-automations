// CellarTracker -> Notion wine mirrors, plus the Wine Cellar snapshot quotes.
// One run:
//   refresh the six CellarTracker CSV exports into KV (ct:<Table>), which the
//   other wine jobs read; then
//   A mirror the cellar (List) into Wine Cellar
//   B mirror the "Wishlist" tag (Tag) into Wine Wishlist
//   C mirror consumption (Consumed + Notes) into Wine Log
//   D mirror purchases (Purchase) into Wine Purchases
//   E rewrite the two snapshot quotes at the top of the Wine Cellar page
// CellarTracker is read only. Rows are never deleted; a wine gone from the
// cellar gets Qty 0. Hand edits elsewhere are left alone.
import { CT_TABLES, ctGet, fetchCtTable, nyToday, pageValue, parseCsv, plain, toProp } from "../lib.js";
import { NOTION } from "../config.js";

const CACHE_MAX_AGE_H = 48;
const PAGE_ID = NOTION.WINE_PAGE;
const CELLAR_DB = NOTION.WINE_CELLAR_DB;
const WISHLIST_DB = NOTION.WINE_WISHLIST_DB;
const LOG_DB = NOTION.WINE_LOG_DB;
const PURCHASES_DB = NOTION.WINE_PURCHASES_DB;
const NV_CODES = new Set(["1001", "1000", "0", ""]);
const DRINK_NOW = "🟢 Drink now";
const CRITIC_MAP = [["WA", "RP"], ["WS", "WS"], ["JS", "JS"], ["AG", "Vinous"], ["JR", "JR"]];
const NO_SCORES_NOTE = (d) => `No critic scores in CellarTracker export (checked ${d})`;
const SCORES_NOTE = (d) => `Critic scores from CellarTracker export (checked ${d})`;

export const sanitize = (t) => String(t || "").replace(/ — /g, ", ").replace(/—/g, "-");
export function norm(t) {
  let s = String(t || "").normalize("NFKC").replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  return s.split(/\s+/).filter(Boolean).join(" ").toLowerCase();
}
export function vintageLabel(v) {
  if (v === null || v === undefined) return "NV";
  const s = String(typeof v === "number" && Number.isInteger(v) ? v : v).trim();
  return NV_CODES.has(s) || s.toUpperCase() === "NV" ? "NV" : s;
}
export function stripVintage(title, label) {
  let t = String(title || "").trim();
  for (const suf of [" " + label, " NV"]) if (t.endsWith(suf)) return t.slice(0, -suf.length).trim();
  return t;
}
export const fnum = (s) => { const v = parseFloat(String(s ?? "").trim() || "0"); return Number.isFinite(v) ? v : 0; };
export function halfUp(x, places) { const f = 10 ** places; return Math.round((x + Math.sign(x) * 1e-9) * f) / f; }
export const wholeDollars = (x) => Math.round(halfUp(x, 0)).toLocaleString("en-US");
const numDiffers = (a, b, tol) => (a == null || b == null ? (a == null) !== (b == null) : Math.abs(a - b) > tol);
const joinRegion = (region, country) => [region || "", country || ""].map((x) => x.trim()).filter((x) => x && x !== "Unknown").join(", ");
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const keyStr = (k) => k.join("\u0001");

export function groupCellar(listRows) {
  const groups = new Map();
  for (const r of listRows) {
    const k = keyStr([norm(r.Wine), vintageLabel(r.Vintage)]);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const out = new Map();
  for (const [k, rs] of groups) {
    let top = rs[0];
    for (const r of rs) if (fnum(r.Quantity) > fnum(top.Quantity)) top = r;
    out.set(k, {
      wine: (top.Wine || "").trim(), vintage: vintageLabel(top.Vintage), iwine: (top.iWine || "").trim(),
      qty: Math.trunc(rs.reduce((a, r) => a + fnum(r.Quantity), 0)), valuation: fnum(top.Valuation), ct: fnum(top.CT),
      color: (top.Color || "").trim(), varietal: (top.Varietal || "").trim(), region: joinRegion(top.Region, top.Country),
    });
  }
  return out;
}
export function cellarStats(listRows) {
  let bottles = 0, value = 0;
  const wines = new Set();
  for (const r of listRows) {
    const q = Math.trunc(fnum(r.Quantity));
    bottles += q;
    value += fnum(r.Price) * q;
    const wid = (r.iWine || r.Wine || "").trim();
    if (wid) wines.add(wid);
  }
  return [bottles, wines.size, value];
}
function criticScores(row) {
  const out = {};
  for (const [col, prop] of CRITIC_MAP) { const v = fnum((row || {})[col]); if (v) out[prop] = halfUp(v, 1); }
  return out;
}
export function snapshotText(bottles, wines, value, drinkNow, spend, orders, spendBottles, today) {
  return ` ${bottles} bottles across ${wines} wines, total value $${wholeDollars(value)}. ${drinkNow} wines are in their drinking window right now (see the 🟢 Drink Now view below). Lifetime spend $${wholeDollars(spend)} across ${orders} orders and ${spendBottles} bottles. Refreshed by the daily 8:55am sync. Last updated ${today}.`;
}
export function arrivingText(incoming) {
  if (!incoming.length) return " nothing on order right now.";
  const stores = [];
  for (const r of incoming) if (!stores.includes(r.store)) stores.push(r.store);
  const bottles = incoming.reduce((a, r) => a + r.qty, 0);
  const value = incoming.reduce((a, r) => a + r.total, 0);
  const minOf = (xs) => (xs.length ? xs.sort()[0] : "");
  const expected = minOf(incoming.map((r) => r.delivered_on).filter(Boolean));
  const ordered = minOf(incoming.map((r) => r.purchased).filter(Boolean));
  return ` ${bottles} bottles from ${stores.join(" and ")}, $${wholeDollars(value)} in total, expected ${expected || "date not set"}, ordered ${ordered || "date not set"}. See the Arriving soon view in 🧾 Wine Purchases below.`;
}
function quoteRichText(emoji, label, text) {
  const seg = (c, bold) => { const s = { type: "text", text: { content: sanitize(c) } }; if (bold) s.annotations = { bold: true }; return s; };
  return [seg(emoji + " "), seg(label, true), seg(text)];
}
function indexPages(pages, keyFn) {
  const live = pages.filter((p) => !p.archived && !p.in_trash).sort((a, b) => cmp(a.created_time || "", b.created_time || ""));
  const idx = new Map();
  let dups = 0;
  for (const p of live) { const k = keyFn(p); if (idx.has(k)) { dups++; continue; } idx.set(k, p); }
  return [idx, dups];
}
const rt = (v) => toProp("rich_text", sanitize(v));
const title = (v) => toProp("title", sanitize(v));
const pv = (p, n) => (n in p.properties ? pageValue(p, n) : null);

async function ensureSelectOptions(nc, dbId, propName, wanted, log, report) {
  const schema = (await nc.retrieveDatabase(dbId)).properties[propName];
  if (!schema || !["select", "multi_select"].includes(schema.type)) throw new Error(`${propName} is missing or is no longer a select`);
  const kind = schema.type;
  const have = new Set(schema[kind].options.map((o) => o.name));
  const add = [];
  for (const w of wanted) if (w && !have.has(w) && !add.includes(w)) add.push(w);
  if (!add.length) return;
  for (const n of add) if (n.includes(",")) throw new Error(`select option for ${propName} contains a comma`);
  const options = schema[kind].options.map((o) => Object.fromEntries(["id", "name", "color"].filter((k) => o[k]).map((k) => [k, o[k]])));
  for (const n of add) options.push({ name: n });
  await nc.write(`add ${propName} option(s) ${add.join(", ")}`, "PATCH", `/databases/${dbId}`, { properties: { [propName]: { [kind]: { options } } } });
  report.push(`added ${propName} option(s): ${add.join(", ")}`);
}

// ---------------------------------------------------------------- exports

/** Refresh the CSVs. Returns {tables: {name: {rows, ageH}}, notes}. The KV copy is a plain cache that
 * the other wine jobs read, so it is refreshed in preview too. */
export async function refreshExports(env, dryRun) {
  const tables = {}, notes = [];
  const now = new Date().toISOString();
  for (const [name, params] of CT_TABLES) {
    try {
      const text = await fetchCtTable(env, params);
      await env.STATE.put(`ct:${name}`, JSON.stringify({ at: now, text }));
      tables[name] = { rows: parseCsv(text), ageH: 0 };
      continue;
    } catch (e) {
      notes.push(`download of ${name} did not work (${e.message})`);
    }
    const cached = await ctGet(env, name);
    if (cached) { tables[name] = { rows: parseCsv(cached.text), ageH: cached.ageH }; notes.push(`${name}: using cached export ${cached.ageH.toFixed(1)} h old`); }
    else notes.push(`${name}: no cached export`);
  }
  return { tables, notes };
}
const usable = (tables, name) => tables[name] && tables[name].ageH <= CACHE_MAX_AGE_H;

// ---------------------------------------------------------------- A: cellar

async function syncCellar(nc, tables, today, log, report) {
  const listRows = tables.List.rows;
  const avail = new Map();
  if (tables.Availability) for (const r of tables.Availability.rows) avail.set((r.iWine || "").trim(), r);
  else report.push("Availability export missing, new wines get no critic scores");
  const groups = groupCellar(listRows);
  const pages = await nc.queryDatabase(CELLAR_DB);
  const key = (p) => { const lab = vintageLabel(pv(p, "Vintage")); return keyStr([norm(stripVintage(pv(p, "Name"), lab)), lab]); };
  const [idx, dups] = indexPages(pages, key);
  if (dups) report.push(`Wine Cellar: ${dups} duplicate Name+Vintage rows left as they are`);
  const added = [], updated = [], zeroed = [];
  await ensureSelectOptions(nc, CELLAR_DB, "Color", [...groups].filter(([k]) => !idx.has(k)).map(([, g]) => g.color), log, report);
  for (const [k, g] of [...groups].sort((a, b) => cmp(a[0], b[0]))) {
    const page = idx.get(k);
    if (!page) {
      const props = { Name: title(`${g.wine} ${g.vintage}`), Varietal: rt(g.varietal), Region: rt(g.region), Qty: toProp("number", g.qty), Value: toProp("number", halfUp(g.valuation, 2)) };
      if (g.vintage !== "NV" && /^\d+$/.test(g.vintage)) props.Vintage = toProp("number", +g.vintage);
      if (g.color) props.Color = toProp("select", g.color);
      if (g.ct) props["CT Score"] = toProp("number", halfUp(g.ct, 1));
      const scores = criticScores(avail.get(g.iwine));
      for (const [p, v] of Object.entries(scores)) props[p] = toProp("number", v);
      props["Scores Notes"] = rt(Object.keys(scores).length ? SCORES_NOTE(today) : NO_SCORES_NOTE(today));
      await nc.createPage(CELLAR_DB, props);
      added.push(`${g.wine} ${g.vintage} (${g.qty} bottles${Object.keys(scores).length ? ", scores: " + Object.keys(scores).sort().join(", ") : ""})`);
      continue;
    }
    const changes = {};
    if (pv(page, "Qty") !== g.qty) changes.Qty = toProp("number", g.qty);
    if (g.valuation > 0) { const v = halfUp(g.valuation, 2); if (numDiffers(v, pv(page, "Value"), 0.0051)) changes.Value = toProp("number", v); }
    if (g.ct > 0) { const v = halfUp(g.ct, 1); if (numDiffers(v, pv(page, "CT Score"), 0.051)) changes["CT Score"] = toProp("number", v); }
    if (Object.keys(changes).length) { await nc.updatePage(page.id, changes); updated.push(`${g.wine} ${g.vintage} (${Object.keys(changes).sort().join(", ")})`); }
  }
  for (const [k, page] of idx) {
    if (!groups.has(k) && (pv(page, "Qty") || 0) > 0) { await nc.updatePage(page.id, { Qty: toProp("number", 0) }); zeroed.push(pv(page, "Name")); }
  }
  const bottles = [...groups.values()].reduce((a, g) => a + g.qty, 0);
  for (const [label, items] of [["added", added], ["updated", updated], ["zeroed", zeroed]]) for (const i of items) report.push(`Wine Cellar ${label}: ${i}`);
  return [`CT ${groups.size} wines / ${bottles} bottles vs ${idx.size} Wine Cellar rows`, added.length + updated.length + zeroed.length, listRows];
}

// ---------------------------------------------------------------- B: wishlist

async function syncWishlist(nc, tables, log, report) {
  const src = new Map();
  let star = 0;
  for (const r of tables.Tag.rows) {
    const ln = (r.ListName || "").trim();
    if (ln === "*Wishlist") star++;
    if (ln !== "Wishlist") continue;
    const k = keyStr([norm(r.Wine), vintageLabel(r.Vintage)]);
    if (!src.has(k)) src.set(k, r);
  }
  const pages = await nc.queryDatabase(WISHLIST_DB);
  const [idx, dups] = indexPages(pages, (p) => { const lab = vintageLabel(pv(p, "Vintage")); return keyStr([norm(stripVintage(pv(p, "Name"), lab)), lab]); });
  const neu = [...src].sort((a, b) => cmp(a[0], b[0])).filter(([k]) => !idx.has(k));
  await ensureSelectOptions(nc, WISHLIST_DB, "Color", neu.map(([, r]) => (r.Color || "").trim()), log, report);
  for (const [, r] of neu) {
    const wine = (r.Wine || "").trim(), lab = vintageLabel(r.Vintage);
    const region = (r.Region || "").trim(), country = (r.Country || "").trim();
    const props = { Name: title(`${wine} ${lab}`), Vintage: rt(lab), Varietal: rt((r.Varietal || "").trim()), Region: rt(region === "Unknown" ? "" : region), Country: rt(country === "Unknown" ? "" : country) };
    if ((r.Color || "").trim()) props.Color = toProp("select", r.Color.trim());
    await nc.createPage(WISHLIST_DB, props);
    report.push(`Wine Wishlist added: ${wine} ${lab}`);
  }
  const left = [...idx.keys()].filter((k) => !src.has(k)).length;
  if (left) report.push(`Wine Wishlist: ${left} rows are no longer on the CT wishlist (left alone)`);
  if (star) report.push(`Wine Wishlist: ${star} CT rows tagged "*Wishlist" are not mirrored`);
  if (dups) report.push(`Wine Wishlist: ${dups} duplicate Name+Vintage rows left as they are`);
  return [`${src.size} CT wishlist wines vs ${idx.size} Wine Wishlist rows`, neu.length];
}

// ---------------------------------------------------------------- C: log

const iso = (mdy) => {
  mdy = (mdy || "").trim();
  if (!mdy) return "";
  const p = mdy.split("/");
  if (p.length !== 3 || p.some((x) => !/^\d+$/.test(x))) return "";
  return `${p[2].padStart(4, "0")}-${p[0].padStart(2, "0")}-${p[1].padStart(2, "0")}`;
};
const num2 = (s) => { const v = parseFloat(s); return Number.isFinite(v) && v ? Math.round(v * 100) / 100 : null; };

export function logRows(consumed, notesRows) {
  const notes = new Map();
  for (const r of notesRows || []) notes.set(r.iWine, { rating: num2(r.Rating), note: (r.TastingNotes || "").trim() });
  const rows = [];
  for (const r of consumed) {
    const vint = (r.Vintage || "").trim();
    const label = NV_CODES.has(vint) ? "NV" : vint;
    const name = (r.Wine || "").trim();
    let note = (r.ConsumptionNote || "").trim();
    const mine = notes.get(r.iWine) || {};
    if (!note && mine.note) note = mine.note;
    const appellation = (r.Appellation || "").trim();
    rows.push({
      key: r.iConsumed, title: `${name} ${label}`, date: iso(r.Consumed), quarter: `${r.ConsumedYear} ${r.ConsumedQuarter}`,
      how: (r.ShortType || "").trim() || "Drank", color: (r.Color || "").trim(), category: (r.Category || "").trim(),
      varietal: (r.MasterVarietal || "").trim(), region: [(r.Region || "").trim(), (r.Country || "").trim()].filter((x) => x && x !== "Unknown").join(", "),
      appellation: appellation !== "Unknown" ? appellation : "", size: (r.Size || "").trim(), vintage: label,
      value: num2(r.Value), rating: mine.rating ?? null, note,
    });
  }
  rows.sort((a, b) => cmp(b.date, a.date));
  return rows;
}
function logProps(r, full) {
  const props = {};
  if (full) {
    props.Name = title(r.title);
    props["CT ID"] = rt(r.key);
    for (const [p, f] of [["Vintage", "vintage"], ["Varietal", "varietal"], ["Region", "region"], ["Appellation", "appellation"], ["Size", "size"]]) if (r[f]) props[p] = rt(r[f]);
    for (const [p, f] of [["Quarter", "quarter"], ["Color", "color"], ["Style", "category"]]) if (r[f]) props[p] = toProp("select", r[f]);
  }
  if (r.date) props.Date = toProp("date", r.date);
  if (r.how) props.How = toProp("select", r.how);
  if (r.value != null) props.Value = toProp("number", r.value);
  if (r.rating != null) props["My Score"] = toProp("number", r.rating);
  if (r.note) props.Note = rt(r.note);
  return props;
}
function logChanges(r, page) {
  const want = logProps(r, false), out = {};
  if (want.Date && pv(page, "Date") !== r.date) out.Date = want.Date;
  if (want.How && pv(page, "How") !== r.how) out.How = want.How;
  if (want.Value && numDiffers(r.value, pv(page, "Value"), 0.0051)) out.Value = want.Value;
  if (want["My Score"] && numDiffers(r.rating, pv(page, "My Score"), 0.0051)) out["My Score"] = want["My Score"];
  if (want.Note && (pv(page, "Note") || "").trim() !== sanitize(r.note).trim()) out.Note = want.Note;
  return out;
}
async function syncLog(nc, tables, log, report) {
  const rows = logRows(tables.Consumed.rows, tables.Notes ? tables.Notes.rows : []);
  for (const [p, f] of [["Quarter", "quarter"], ["How", "how"], ["Color", "color"], ["Style", "category"]])
    await ensureSelectOptions(nc, LOG_DB, p, [...new Set(rows.map((r) => r[f]).filter(Boolean))].sort(), log, report);
  const [idx, dups] = indexPages(await nc.queryDatabase(LOG_DB), (p) => (pv(p, "CT ID") || "").trim());
  let added = 0, refreshed = 0, noteKept = 0;
  for (const r of rows) {
    const page = idx.get(String(r.key));
    if (!page) { await nc.createPage(LOG_DB, logProps(r, true)); report.push(`Wine Log added: ${r.title} on ${r.date}`); added++; continue; }
    const ch = logChanges(r, page);
    if (!r.note && (pv(page, "Note") || "").trim()) noteKept++;
    if (Object.keys(ch).length) { await nc.updatePage(page.id, ch); report.push(`Wine Log refreshed: ${r.title} on ${r.date} (${Object.keys(ch).sort().join(", ")})`); refreshed++; }
  }
  const keys = new Set(rows.map((r) => String(r.key)));
  const gone = [...idx.keys()].filter((k) => k && !keys.has(k)).length;
  if (gone) report.push(`Wine Log: ${gone} CT IDs no longer in the export (left alone)`);
  if (noteKept) report.push(`Wine Log: ${noteKept} rows keep a Note that CT no longer has (never blanked)`);
  if (dups) report.push(`Wine Log: ${dups} duplicate CT ID rows left as they are`);
  return [`${rows.length} consumption records vs ${idx.size} Wine Log rows`, added + refreshed];
}

// ---------------------------------------------------------------- D: purchases

const storeName = (raw) => {
  raw = (raw || "").trim() || "Unknown";
  if (!raw.includes(",")) return raw;
  const i = raw.indexOf(",");
  return `${raw.slice(0, i).trim()} (${raw.slice(i + 1).trim().replace(/,/g, " ")})`;
};
const r2 = (x) => Math.round(x * 100) / 100;
export function purchaseRows(raw) {
  const out = raw.map((r) => {
    let vintage = (r.Vintage || "").trim();
    vintage = NV_CODES.has(vintage) ? "NV" : vintage;
    const wine = (r.Wine || "").trim(), qty = Math.trunc(fnum(r.Quantity)), price = r2(fnum(r.Price));
    const pdate = iso(r.PurchaseDate);
    return {
      key: (r.iPurchase || "").trim(), title: `${wine} ${vintage}`.trim(), vintage, purchased: pdate, delivered_on: iso(r.DeliveryDate),
      delivered: (r.Delivered || "").trim().toLowerCase() === "true", year: pdate.slice(0, 4), store: storeName(r.StoreName),
      price, qty, total: r2(price * qty), remaining: Math.trunc(fnum(r.Remaining)), size: (r.Size || "").trim(),
      color: (r.Color || "").trim(), category: (r.Category || "").trim(), varietal: (r.Varietal || "").trim(),
      region: [(r.Region || "").trim(), (r.Country || "").trim()].filter(Boolean).join(", "), appellation: (r.Appellation || "").trim(),
    };
  });
  out.sort((a, b) => cmp(a.purchased, b.purchased) || cmp(a.title, b.title));
  return out;
}
export function summarise(rs) {
  let total = 0;
  const byStore = {};
  for (const r of rs) { total += r.total; byStore[r.store] = r2((byStore[r.store] || 0) + r.total); }
  return { orders: rs.length, bottles: rs.reduce((a, r) => a + r.qty, 0), total_spend: r2(total), unattributed: r2(byStore.Unknown || 0) };
}
function purchaseProps(r, full) {
  const props = {};
  if (full) {
    props.Name = title(r.title);
    props["CT ID"] = rt(r.key);
    for (const [p, f] of [["Vintage", "vintage"], ["Varietal", "varietal"], ["Region", "region"], ["Appellation", "appellation"], ["Size", "size"]]) if (r[f]) props[p] = rt(r[f]);
    for (const [p, f] of [["Year", "year"], ["Color", "color"], ["Style", "category"]]) if (r[f]) props[p] = toProp("select", r[f]);
  }
  if (r.purchased) props.Purchased = toProp("date", r.purchased);
  if (r.delivered_on) props["Delivered On"] = toProp("date", r.delivered_on);
  props.Arrived = toProp("checkbox", r.delivered);
  props.Store = toProp("select", r.store);
  props.Price = toProp("number", r.price);
  props.Qty = toProp("number", r.qty);
  props.Total = toProp("number", r.total);
  props.Remaining = toProp("number", r.remaining);
  return props;
}
function purchaseChanges(r, page) {
  const want = purchaseProps(r, false), out = {};
  const v = (k) => pv(page, k);
  if (want.Purchased && v("Purchased") !== r.purchased) out.Purchased = want.Purchased;
  if (want["Delivered On"] && v("Delivered On") !== r.delivered_on) out["Delivered On"] = want["Delivered On"];
  if (!!v("Arrived") !== r.delivered) out.Arrived = want.Arrived;
  if (v("Store") !== r.store) out.Store = want.Store;
  for (const [p, f] of [["Price", "price"], ["Total", "total"]]) if (numDiffers(r[f], v(p), 0.0051)) out[p] = want[p];
  for (const [p, f] of [["Qty", "qty"], ["Remaining", "remaining"]]) if (numDiffers(r[f], v(p), 0.5)) out[p] = want[p];
  return out;
}
async function syncPurchases(nc, tables, log, report) {
  const rows = purchaseRows(tables.Purchase.rows);
  for (const [p, f] of [["Year", "year"], ["Store", "store"], ["Color", "color"], ["Style", "category"]])
    await ensureSelectOptions(nc, PURCHASES_DB, p, [...new Set(rows.map((r) => r[f]).filter(Boolean))].sort(), log, report);
  const [idx, dups] = indexPages(await nc.queryDatabase(PURCHASES_DB), (p) => (pv(p, "CT ID") || "").trim());
  let added = 0, refreshed = 0;
  for (const r of rows) {
    const page = idx.get(r.key);
    if (!page) { await nc.createPage(PURCHASES_DB, purchaseProps(r, true)); report.push(`Wine Purchases added: ${r.title}, ${r.purchased || "no date"}`); added++; continue; }
    const ch = purchaseChanges(r, page);
    if (Object.keys(ch).length) { await nc.updatePage(page.id, ch); report.push(`Wine Purchases refreshed: ${r.title}, ${r.purchased || "no date"} (${Object.keys(ch).sort().join(", ")})`); refreshed++; }
  }
  const keys = new Set(rows.map((r) => r.key));
  const gone = [...idx.keys()].filter((k) => k && !keys.has(k)).length;
  if (gone) report.push(`Wine Purchases: ${gone} CT IDs no longer in the export (left alone)`);
  if (dups) report.push(`Wine Purchases: ${dups} duplicate CT ID rows left as they are`);
  const summary = summarise(rows);
  const pend = rows.filter((r) => !r.delivered).sort((a, b) => cmp(a.delivered_on || "9999", b.delivered_on || "9999") || cmp(a.title, b.title));
  if (summary.unattributed) report.push(`Wine Purchases: $${wholeDollars(summary.unattributed)} of $${wholeDollars(summary.total_spend)} lifetime spend sits under CT's literal "Unknown" store`);
  return [`${rows.length} purchase records vs ${idx.size} Wine Purchases rows`, added + refreshed, summary, pend];
}

// ---------------------------------------------------------------- E: snapshot

function findQuote(blocks, label) {
  const hits = blocks.filter((b) => b.type === "quote" && plain(b.quote.rich_text).startsWith(label));
  if (hits.length !== 1) throw new Error(`expected one quote starting "${label}" on the Wine Cellar page, found ${hits.length}`);
  return hits[0];
}
async function updateSnapshot(nc, listRows, summary, pend, today, report) {
  const [bottles, wines, value] = cellarStats(listRows);
  let drinkNow = 0;
  for (const p of await nc.queryDatabase(CELLAR_DB)) {
    if (p.archived || p.in_trash) continue;
    const f = ((p.properties || {})["Drink Status"] || {}).formula || {};
    if ((f.string || "").trim() === DRINK_NOW) drinkNow++;
  }
  const blocks = await nc.getBlockChildren(PAGE_ID);
  const snap = findQuote(blocks, "🍷 Cellar snapshot:");
  const arr = findQuote(blocks, "📦 Arriving soon:");
  const snapRt = quoteRichText("🍷", "Cellar snapshot:", snapshotText(bottles, wines, value, drinkNow, summary.total_spend, summary.orders, summary.bottles, today));
  const arrRt = quoteRichText("📦", "Arriving soon:", arrivingText(pend));
  await nc.updateBlock(snap.id, { quote: { rich_text: snapRt } });
  if (plain(arr.quote.rich_text) !== arrRt.map((s) => s.text.content).join("")) {
    await nc.updateBlock(arr.id, { quote: { rich_text: arrRt } });
    report.push("Arriving soon line changed");
  }
  return `snapshot ${bottles} bottles, ${wines} wines, $${wholeDollars(value)}, ${drinkNow} drink now`;
}

// ---------------------------------------------------------------- run

export async function run({ env, nc, log, dryRun }) {
  const today = nyToday();
  const { tables, notes } = await refreshExports(env, dryRun);
  for (const n of notes) log("CT: " + n);
  if (!usable(tables, "List")) { log(`WINE CELLAR SYNC FAILED: the List export could not be downloaded and no cached copy under ${CACHE_MAX_AGE_H} h exists`); return 1; }
  const report = [], counts = [], problems = [];
  let changed = 0, listRows = null, summary = null, pend = null;
  const section = async (name, need, fn) => {
    if (!need.every((t) => usable(tables, t))) { problems.push(`${name} skipped, no usable ${need.join("/")} export`); return null; }
    try { return await fn(); } catch (e) { problems.push(`${name}: ${e.message}`); return null; }
  };
  let res = await section("cellar", ["List"], () => syncCellar(nc, tables, today, log, report));
  if (res) { counts.push(res[0]); changed += res[1]; listRows = res[2]; }
  res = await section("wishlist", ["Tag"], () => syncWishlist(nc, tables, log, report));
  if (res) { counts.push(res[0]); changed += res[1]; }
  res = await section("log", ["Consumed"], () => syncLog(nc, tables, log, report));
  if (res) { counts.push(res[0]); changed += res[1]; }
  res = await section("purchases", ["Purchase"], () => syncPurchases(nc, tables, log, report));
  if (res) { counts.push(res[0]); changed += res[1]; summary = res[2]; pend = res[3]; }
  if (listRows && summary) {
    res = await section("snapshot", ["List"], () => updateSnapshot(nc, listRows, summary, pend, today, report));
    if (res) counts.push(res);
  } else problems.push("snapshot skipped because an earlier section did not finish");
  for (const line of report) log(line);
  log(changed === 0 && !problems.length ? `WINE CELLAR SYNC: in sync: ${counts.join("; ")}` : `WINE CELLAR SYNC: ${changed} changes: ${counts.join("; ")}`);
  for (const p of problems) log(`WINE CELLAR SYNC FAILED: ${p}`);
  return problems.length ? 1 : 0;
}
