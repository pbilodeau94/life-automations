// csv-to-notion: keep a Notion database in step with a CSV export, such as a cellar or
// collection app, a bank or budgeting export, a habit tracker, a Google Sheet published as CSV.
// The CSV is the source for the columns you map; every other property is yours to edit.
//
// options:
//   url        CSV URL; "${NAME}" is filled from secrets, e.g. "https://example.com/export?user=${APP_USER}&pw=${APP_PASSWORD}"
//   database   Notion database id
//   key        { column: "Id", property: "Item ID" }: how a CSV line finds its row
//   map        property -> CSV column, e.g. { Name: "Title", Quantity: "Qty", Price: "Price" }
//   fillOnly   properties written only while empty (a hand edit wins), e.g. ["Notes"]
//   missing    optional { property: "Status", value: "Gone" }: set on rows whose key left the CSV.
//              Rows are never deleted.
//   minRows    refuse to run when the CSV has fewer lines than this (a broken export must not
//              mark everything missing). Default 1.
import { parseCsv, fromProp } from "../core/lib.js";
import { schemaOf, prop, val, isEmpty, same } from "../core/schema.js";

export async function run(ctx, o) {
  const { notion, log } = ctx;
  if (!notion) throw new Error("needs NOTION_TOKEN");
  const r = await fetch(o.url);
  if (!r.ok) throw new Error(`CSV HTTP ${r.status}`);
  const lines = parseCsv(await r.text());
  if (lines.length < (o.minRows ?? 1)) throw new Error(`CSV has ${lines.length} lines, fewer than minRows ${o.minRows ?? 1}; nothing changed`);
  if (!(o.key.column in lines[0])) throw new Error(`CSV has no column "${o.key.column}" (has: ${Object.keys(lines[0]).join(", ")})`);
  const schema = await schemaOf(notion, o.database);
  const fillOnly = new Set(o.fillOnly || []);
  const pages = await notion.queryDatabase(o.database);
  const byKey = new Map();
  for (const p of pages) { const k = String(val(p, o.key.property) ?? "").trim(); if (k) byKey.set(k, p); }
  const c = { added: 0, updated: 0, same: 0, missing: 0 };
  const inCsv = new Set();
  for (const line of lines) {
    const k = String(line[o.key.column] ?? "").trim();
    if (!k || inCsv.has(k)) continue;
    inCsv.add(k);
    const page = byKey.get(k), props = {};
    for (const [p, col] of Object.entries(o.map || {})) {
      const want = prop(schema, p, line[col] ?? "");
      if (!page) { props[p] = want; continue; }
      const cur = val(page, p);
      if (fillOnly.has(p) && !isEmpty(cur)) continue;
      if (!same(cur, fromProp({ type: schema[p].type, ...want }))) props[p] = want;
    }
    if (!page) {
      props[o.key.property] = prop(schema, o.key.property, k);
      await notion.createPage(o.database, props); c.added++; log(`added ${k}`);
    } else if (Object.keys(props).length) {
      await notion.updatePage(page.id, props); c.updated++; log(`updated ${k}: ${Object.keys(props).join(", ")}`);
    } else c.same++;
  }
  if (o.missing) {
    for (const [k, page] of byKey) {
      if (inCsv.has(k) || val(page, o.missing.property) === o.missing.value) continue;
      await notion.updatePage(page.id, { [o.missing.property]: prop(schema, o.missing.property, o.missing.value) });
      c.missing++; log(`not in CSV any more: ${k} -> ${o.missing.value}`);
    }
  }
  log(`CSV: ${Object.entries(c).map(([k, v]) => `${v} ${k}`).join(", ")}, ${lines.length} lines, ${pages.length} rows`);
  return 0;
}
