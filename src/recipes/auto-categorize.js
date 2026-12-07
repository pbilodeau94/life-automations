// auto-categorize: fill an empty select (or multi-select) from keyword rules on another
// property. A pantry by aisle, expenses by category, books by genre, tasks by area.
// Only empty values are filled, so a category you pick by hand always stays.
//
// options:
//   database   Notion database id
//   source     property to read (default: the title)
//   target     property to fill, e.g. "Category"
//   rules      { "Produce": ["apple", "banana", "lettuce"], "Dairy": ["milk", "cheese", "yogurt"] }
//              a keyword matches whole words, case and accents ignored; "/regex/" also works
//   fallback   optional value when nothing matches (default: leave empty)
import { fold } from "../core/lib.js";
import { schemaOf, prop, titleProp, val, isEmpty } from "../core/schema.js";

export function categorize(text, rules) {
  const t = ` ${fold(text).replace(/[^a-z0-9]+/g, " ")} `;
  for (const [cat, words] of Object.entries(rules)) {
    for (const w of [].concat(words)) {
      const m = /^\/(.+)\/([a-z]*)$/.exec(w);
      if (m ? new RegExp(m[1], m[2] || "i").test(text) : t.includes(` ${fold(w).replace(/[^a-z0-9]+/g, " ").trim()} `) || t.includes(` ${fold(w).replace(/[^a-z0-9]+/g, " ").trim()}s `)) return cat;
    }
  }
  return null;
}

export async function run(ctx, o) {
  const { notion, log } = ctx;
  if (!notion) throw new Error("needs NOTION_TOKEN");
  const schema = await schemaOf(notion, o.database);
  const source = o.source || titleProp(schema);
  if (!schema[o.target]) throw new Error(`no property "${o.target}"`);
  const pages = await notion.queryDatabase(o.database, { property: o.target, [schema[o.target].type]: { is_empty: true } });
  let filled = 0, unknown = [];
  for (const p of pages) {
    if (!isEmpty(val(p, o.target))) continue;
    const text = String(val(p, source) || "");
    const cat = categorize(text, o.rules || {}) || o.fallback || null;
    if (!cat) { unknown.push(text); continue; }
    await notion.updatePage(p.id, { [o.target]: prop(schema, o.target, schema[o.target].type === "multi_select" ? [cat] : cat) });
    filled++;
  }
  log(`AUTO CATEGORIZE: ${filled} filled, ${unknown.length} with no matching rule${unknown.length ? ` (${unknown.slice(0, 10).join(", ")})` : ""}`);
  return 0;
}
