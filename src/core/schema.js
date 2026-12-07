// Helpers that write a value by looking up the property's type in the database schema,
// so a config only names properties ("Status") and never says what type they are.
import { toProp, fromProp } from "./lib.js";

export async function schemaOf(notion, dbId) {
  const db = await notion.retrieveDatabase(dbId);
  const out = {};
  for (const [name, p] of Object.entries(db.properties || {})) out[name] = { type: p.type, options: ((p[p.type] || {}).options || []).map((o) => o.name) };
  return out;
}

/** The title property's name. */
export const titleProp = (schema) => Object.keys(schema).find((k) => schema[k].type === "title");

/** Property object for `value`, typed from the schema. Throws on a missing property. */
export function prop(schema, name, value) {
  const s = schema[name];
  if (!s) throw new Error(`the database has no property "${name}" (has: ${Object.keys(schema).join(", ")})`);
  let v = value;
  if (s.type === "number" && typeof v === "string") v = v.trim() === "" ? null : Number(v.replace(/[^0-9.\-]/g, ""));
  if (s.type === "number" && Number.isNaN(v)) v = null;
  if (s.type === "checkbox" && typeof v === "string") v = /^(1|true|yes|y|x)$/i.test(v.trim());
  if (s.type === "multi_select" && typeof v === "string") v = v.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  if (["created_time", "last_edited_time", "formula", "rollup", "unique_id", "created_by", "last_edited_by"].includes(s.type)) throw new Error(`property "${name}" is computed by Notion and cannot be written`);
  if (s.type === "date" && typeof v === "string" && v && !/^\d{4}-\d\d-\d\d/.test(v)) { const t = Date.parse(v); v = Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10); }
  if (s.type === "date" && v === "") v = null;
  if (s.type === "url" && v === "") v = null;
  if (["email", "phone_number"].includes(s.type)) return { [s.type]: v || null };
  return toProp(s.type, v);
}

/** Plain value of a property on a page, null when the property is missing. */
export const val = (page, name) => (page.properties && name in page.properties ? fromProp(page.properties[name]) : null);

/** True when a property holds nothing a person typed. */
export const isEmpty = (v) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);

/** Comparable string form of a value, so unchanged values are not written again. */
export const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
function norm(v) {
  if (v === undefined || v === "") return null;
  if (typeof v === "string" && /^\d{4}-\d\d-\d\d/.test(v)) return v.slice(0, 10) + (v.length > 10 ? v.slice(10, 16) : "");
  if (Array.isArray(v)) return [...v].map(String).sort();
  return v;
}
