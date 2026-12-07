// stats: counts from your databases written as data.json to a GitHub gist, for a chart page
// you can embed in Notion (dashboard/index.html reads it). Books by month, movies by genre,
// workouts by type, spending by category.
//
// options:
//   gist       gist id (secret GITHUB_GIST_TOKEN: a token with gist read and write)
//   file       file name in the gist (default "data.json")
//   title      dashboard title
//   charts     [{ name: "Books per month", database, filter, by: "month" | <property>, date: "Date", sum, top }]
//              by "month" groups by the date property's month; any other value groups by that
//              property (select, multi-select, status, checkbox, text). sum adds up a number property.
//              top keeps the N biggest groups.
import { val } from "../core/schema.js";

export function group(rows, c) {
  const m = new Map();
  for (const r of rows) {
    let keys;
    if (c.by === "month") { const d = val(r, c.date || "Date"); if (!d) continue; keys = [String(d).slice(0, 7)]; }
    else { const v = val(r, c.by); keys = Array.isArray(v) ? v : [v === null || v === undefined || v === "" ? "(none)" : String(v)]; }
    const add = c.sum ? Number(val(r, c.sum)) || 0 : 1;
    for (const k of keys) m.set(k, (m.get(k) || 0) + add);
  }
  let out = [...m].map(([label, value]) => ({ label, value: Math.round(value * 100) / 100 }));
  out.sort(c.by === "month" ? (a, b) => a.label.localeCompare(b.label) : (a, b) => b.value - a.value);
  if (c.top) out = out.slice(0, c.top);
  return out;
}

export async function run(ctx, o) {
  const { notion, log, dryRun, env } = ctx;
  if (!notion) throw new Error("needs NOTION_TOKEN");
  const charts = [];
  for (const c of o.charts || []) {
    const rows = await notion.queryDatabase(c.database, c.filter || undefined);
    charts.push({ name: c.name, kind: c.by === "month" ? "time" : "bars", data: group(rows, c), total: rows.length });
  }
  const content = JSON.stringify({ title: o.title || "Dashboard", updated: new Date().toISOString(), charts }, null, 1);
  const file = o.file || "data.json";
  if (dryRun) { log(`DRY RUN: would update gist ${o.gist} ${file} (${content.length} bytes, ${charts.length} charts)`); return 0; }
  if (!env.GITHUB_GIST_TOKEN) throw new Error("GITHUB_GIST_TOKEN secret is not set");
  const r = await fetch(`https://api.github.com/gists/${o.gist}`, {
    method: "PATCH", body: JSON.stringify({ files: { [file]: { content } } }),
    headers: { Authorization: `Bearer ${env.GITHUB_GIST_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "notion-automation-kit", "Content-Type": "application/json" },
  });
  if (!r.ok) throw new Error(`gist update failed: HTTP ${r.status}`);
  log(`STATS: ${charts.map((c) => `${c.name} (${c.total} rows)`).join(", ")} -> gist`);
  return 0;
}
