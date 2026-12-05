// Notion Shopping List <-> a Todoist project (default "Groceries"), plus Pantry restock.
//  a. open Notion rows become Todoist tasks
//  b. tasks checked off in Todoist mark the row Bought; deleted tasks mark it Skipped
//  b2. every Bought item that matches a Pantry row by name sets that row to Stocked
//  c. tasks for rows no longer open are removed
//  d. tasks added in Todoist (e.g. by voice on the phone) become new Notion rows
// State (task id -> Notion id, dropped list, adopt watermark) lives in KV under state:shopping.
// The first run only sets the watermark, so tasks already in the project are not adopted.
import { fromProp, pageValue, toProp, Todoist } from "../lib.js";
import { NOTION, SHOPPING_PROJECT } from "../config.js";

const STATE_KEY = "state:shopping";
const PROJECT = SHOPPING_PROJECT;
const TAG = "SHOPPING SYNC:";
const SHOPPING_DB = NOTION.SHOPPING_DB;
const PANTRY_DB = NOTION.PANTRY_DB;
// Ids of rows to ignore (compact, no dashes), e.g. template rows Notion keeps returning.
const GHOSTS = new Set([]);
const PANTRY_GHOSTS = new Set([]);
const OPEN = (s) => s === "To Buy" || s === "In Cart" || s === null || s === undefined;
const SKIPPED = "Skipped";
const ADOPT_NOTE = "added in Todoist";
const ADOPT_NOTES = [ADOPT_NOTE];
const CLEAR_CAP = 25;

const cid = (pid) => String(pid || "").replace(/-/g, "").trim().toLowerCase();

function taskTitle(r) {
  let t = r.item;
  if (r.qty) t += ` (${r.qty})`;
  if (r.store && r.store !== "Any") t += ` [${r.store}]`;
  return t;
}

export function restockNorm(s) {
  s = (s || "").replace(/\s*\[[^\]]*\]$/, "").replace(/\s*\([^)]*\)$/, "");
  s = s.toLowerCase().trim().replace(/['’,.\-]/g, "").replace(/\s+/g, " ").trim();
  if (s.endsWith("es")) s = s.slice(0, -2);
  else if (s.endsWith("s")) s = s.slice(0, -1);
  return s;
}

function restockPlan(boughtRows, pantryRows) {
  const byNorm = new Map();
  const ambiguous = new Set();
  for (const p of pantryRows) {
    const k = restockNorm(p.item);
    if (byNorm.has(k)) ambiguous.add(k);
    byNorm.set(k, p);
  }
  const toStock = [], seen = new Set(), unmatched = [];
  for (const r of boughtRows) {
    const k = restockNorm(r.item);
    const p = ambiguous.has(k) ? null : byNorm.get(k);
    if (!p) { if (!unmatched.includes(r.item)) unmatched.push(r.item); continue; }
    if (p.stock !== "Stocked" && !seen.has(p.id)) { toStock.push(p); seen.add(p.id); }
  }
  return [toStock, unmatched];
}

const parseUtc = (s) => {
  s = (s || "").trim();
  if (!s) return null;
  const t = Date.parse(s.slice(0, 19) + "Z");
  return Number.isNaN(t) ? null : t;
};
const adoptName = (t) => (t || "").replace(/\s*\[[^\]]*\]$/, "").replace(/\s*\([^)]*\)$/, "").trim();
const utcNow = () => new Date().toISOString().slice(0, 19) + "Z";

export async function run(ctx) {
  const { nc, log, env, dryRun } = ctx;
  let statusType, statusOpts, pages;
  try {
    const sdb = await nc.retrieveDatabase(SHOPPING_DB);
    statusType = sdb.properties.Status.type;
    statusOpts = new Set((sdb.properties.Status[statusType].options || []).map((o) => o.name));
    pages = await nc.queryDatabase(SHOPPING_DB);
  } catch (e) {
    log(`shopping list read failed: ${String(e.message).slice(0, 200)}`);
    log(TAG + " skipped, Notion returned no rows");
    return 1;
  }
  for (const need of ["To Buy", "Bought"]) {
    if (!statusOpts.has(need)) { log(`SYNC FAILED: Shopping List Status has no option ${need}`); return 1; }
  }
  let ghostsDropped = 0;
  const emptyIds = [], rows = [];
  for (const p of pages) {
    if (p.archived || p.in_trash) continue;
    const v = (n) => fromProp(p.properties[n]);
    const r = { id: cid(p.id), item: (v("Item") || "").trim(), qty: v("Qty") || "", store: v("Store"), status: v("Status"), note: v("Note") || "" };
    if (GHOSTS.has(r.id)) ghostsDropped++;
    else if (!r.item) emptyIds.push(r.id);
    else rows.push(r);
  }
  if (emptyIds.length && !rows.length) { log(TAG + " skipped, unrecognized ghost rows"); return 1; }
  const liveEmpty = !rows.length;
  const live = new Map(rows.map((r) => [r.id, r]));
  const canSkip = statusOpts.has(SKIPPED);

  // state + Todoist reads
  const tc = new Todoist(env.TODOIST_TOKEN, { dryRun, log });
  const state = (await env.STATE.get(STATE_KEY, "json")) || {};
  state.watermark = state.watermark || "";
  state.map = Object.fromEntries(Object.entries(state.map || {}).map(([k, v]) => [String(k), cid(v)]));
  state.dropped = [...new Set((state.dropped || []).map(cid))].sort();
  const runStart = utcNow();
  let pid, openTasks;
  const mapped = new Map(), dropped = new Map();
  try {
    pid = (await tc.ensureProject(PROJECT)).id;
    openTasks = String(pid).startsWith("dry-") ? [] : await tc.tasks(pid);
    const openById = new Map(openTasks.map((t) => [t.id, t]));
    for (const [tid, nid] of Object.entries(state.map).sort()) {
      let t = openById.get(tid);
      if (!t) {
        t = await tc.getTask(tid);
        if (!t || t.is_deleted || t.project_id !== pid) { dropped.set(nid, tid); continue; }
      }
      mapped.set(nid, { id: tid, title: t.content || "", completed: !!t.checked });
    }
  } catch (e) {
    log(`SHOPPING SYNC FAILED: todoist ${String(e.message).slice(0, 200)}`);
    return 1;
  }

  const smap = state.map;
  const known = new Set(Object.keys(smap));
  const errors = [];
  const persist = async () => { if (!dryRun) await env.STATE.put(STATE_KEY, JSON.stringify(state)); };

  // a. push
  let pushed = 0;
  state.dropped = [...new Set([...state.dropped, ...dropped.keys()])]
    .filter((n) => live.has(n) && OPEN(live.get(n).status)).sort();
  const droppedSet = new Set(state.dropped);
  for (const r of rows) {
    if (!OPEN(r.status) || mapped.has(r.id) || droppedSet.has(r.id)) continue;
    const note = r.note && !ADOPT_NOTES.includes(r.note) ? r.note : null;
    try {
      const res = await tc.addTask(taskTitle(r), { project_id: pid, description: note });
      smap[String(res.id)] = r.id;
      pushed++;
    } catch (e) {
      errors.push(`add task ${taskTitle(r)}: ${String(e.message).slice(0, 200)}`);
    }
  }
  await persist();

  // b. mark bought
  let bought = 0;
  for (const nid of [...mapped.keys()].sort()) {
    if (!mapped.get(nid).completed) continue;
    const r = live.get(nid);
    if (!r || r.status === "Bought") continue;
    try {
      await nc.updatePage(nid, { Status: toProp(statusType, "Bought") });
      r.status = "Bought";
      bought++;
    } catch (e) {
      errors.push(`mark bought ${r.item}: ${String(e.message).slice(0, 200)}`);
    }
  }

  // b1. deleted on the phone
  const skippedNames = [], droppedNames = [];
  for (const nid of [...dropped.keys()].sort()) {
    const r = live.get(nid);
    if (!r) continue;
    if (!canSkip || !OPEN(r.status)) { droppedNames.push(r.item); continue; }
    try {
      await nc.updatePage(nid, { Status: toProp(statusType, SKIPPED) });
      r.status = SKIPPED;
      skippedNames.push(r.item);
    } catch (e) {
      errors.push(`mark skipped ${r.item}: ${String(e.message).slice(0, 200)}`);
      droppedNames.push(r.item);
    }
  }

  // b2. pantry restock (from every Bought row)
  let pantryOk = true, pantryLine;
  let stockType, prows = [];
  try {
    const pdb = await nc.retrieveDatabase(PANTRY_DB);
    stockType = pdb.properties["Stock Level"].type;
    for (const p of await nc.queryDatabase(PANTRY_DB)) {
      const prid = cid(p.id);
      const item = pageValue(p, "Item") || "";
      if (PANTRY_GHOSTS.has(prid) || !item.trim() || p.archived || p.in_trash) continue;
      prows.push({ id: prid, item, stock: pageValue(p, "Stock Level") });
    }
  } catch (e) {
    log(`pantry read failed: ${String(e.message).slice(0, 200)}`);
    pantryOk = false;
  }
  if (pantryOk) {
    const [toStock, unmatched] = restockPlan(rows.filter((r) => r.status === "Bought"), prows);
    let stocked = 0;
    for (const p of toStock) {
      try { await nc.updatePage(p.id, { "Stock Level": toProp(stockType, "Stocked") }); stocked++; }
      catch (e) { errors.push(`restock ${p.item}: ${String(e.message).slice(0, 200)}`); }
    }
    pantryLine = `PANTRY RESTOCK: ${stocked} rows set to Stocked, ${unmatched.length} unmatched: ${unmatched.join(", ")}`;
  } else {
    pantryLine = "PANTRY RESTOCK: skipped, Pantry unreachable";
  }

  // c. clean up Todoist
  const deleteIds = new Set(), forgetIds = new Set(dropped.keys());
  for (const [nid, t] of mapped) {
    if (t.completed) forgetIds.add(nid);
    else if (!live.has(nid) || !OPEN(live.get(nid).status)) deleteIds.add(nid);
  }
  const taskOf = new Map([...dropped, ...[...mapped].map(([n, t]) => [n, t.id])]);
  const valve = deleteIds.size > CLEAR_CAP;
  let removed = 0;
  if (valve) {
    log(`${TAG} not clearing ${deleteIds.size} tasks (over ${CLEAR_CAP}): ${[...deleteIds].sort().map((n) => mapped.get(n).title).join(", ")}`);
  } else {
    for (const nid of [...deleteIds].sort()) {
      try { await tc.deleteTask(taskOf.get(nid)); }
      catch (e) { errors.push(`delete task ${mapped.get(nid).title}: ${String(e.message).slice(0, 200)}`); continue; }
      delete smap[taskOf.get(nid)];
      removed++;
    }
  }
  for (const nid of [...forgetIds].sort()) { delete smap[taskOf.get(nid)]; removed++; }
  await persist();

  // d. adopt items added on the phone
  let adopted = 0;
  const skippedTitles = [];
  if (!valve) {
    const wm = parseUtc(state.watermark);
    if (wm === null) log("no watermark in the state file, adoption skipped this run");
    const knownNow = new Set([...known, ...Object.keys(smap)]);
    for (const t of openTasks) {
      if (knownNow.has(t.id) || t.checked) continue;
      const added = parseUtc(t.added_at);
      if (wm === null || added === null || !(added > wm)) continue;
      const item = adoptName(t.content);
      if (!item) { skippedTitles.push(t.id || "(no id)"); continue; }
      try {
        const res = await nc.createPage(SHOPPING_DB, {
          Item: toProp("title", item),
          Status: toProp(statusType, "To Buy"),
          Note: toProp("rich_text", ADOPT_NOTE),
        });
        adopted++;
        smap[t.id] = cid(res.id);
      } catch (e) {
        errors.push(`adopt ${item}: ${String(e.message).slice(0, 200)}`);
      }
    }
    await persist();
  }
  if (!valve && pantryOk && !errors.length) {
    state.watermark = runStart;
    await persist();
  }

  let line = `${TAG} +${pushed} to Todoist, ${bought} marked bought, ${removed} tasks cleared, ${adopted} adopted from phone`;
  if (skippedNames.length) line += `, ${skippedNames.length} deleted on phone set to Skipped`;
  if (droppedNames.length) line += `, ${droppedNames.length} deleted on phone (Notion left as is)`;
  if (liveEmpty) line += ", live list empty" + (ghostsDropped ? `, ${ghostsDropped} known ghosts dropped` : "");
  if (emptyIds.length) line += ", skipped empty-title rows: " + emptyIds.join(", ");
  if (skippedTitles.length) line += ", skipped empty-title tasks: " + skippedTitles.join(", ");
  if (errors.length) line += ` (WRITE ERRORS: ${errors.length})`;
  log(line);
  if (skippedNames.length) log("deleted on phone, set to Skipped in Notion: " + skippedNames.join(", "));
  if (droppedNames.length) log("deleted on phone, left as is in Notion: " + droppedNames.join(", "));
  log(pantryLine);
  for (const e of errors) log(e);
  return valve ? 1 : 0;
}
