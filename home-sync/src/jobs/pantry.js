// Fill a blank Category on Pantry & Fridge and Shopping List rows.
// Keyword tables below; only categories that exist as Category options are used.
// Optional extra rules in KV under config:pantry_extra, shaped like
// {"pantry": {"exact": {"oat milk": "Dairy & Eggs"}, "keywords": {"Snacks": ["chips"]}}, "shopping": {...}}
import { pageValue, toProp } from "../lib.js";
import { NOTION } from "../config.js";

const TAG = "PANTRY CATEGORIZER:";
const PANTRY_DB = NOTION.PANTRY_DB;
const SHOPPING_DB = NOTION.SHOPPING_DB;
// Ids of rows to ignore (compact, no dashes), e.g. template rows Notion keeps returning.
const GHOSTS = new Set([]);
const kw = (s) => s.split(",").map((k) => k.trim()).filter(Boolean);

const PANTRY_TABLE = {
  "Protein": kw("chicken, beef, pork, turkey, lamb, bacon, sausage, ham, steak, ground, mince, salmon, tuna, cod, shrimp, prawn, fish, tofu, tempeh, egg, eggs, seitan"),
  "Produce": kw("lettuce, spinach, kale, arugula, tomato, onion, garlic, ginger, potato, carrot, celery, pepper, broccoli, cauliflower, cucumber, zucchini, squash, mushroom, avocado, lemon, lime, apple, banana, berry, berries, grape, orange, herb, cilantro, parsley, basil, scallion, leek, cabbage, corn, bean sprout, greens"),
  "Grains": kw("rice, quinoa, oats, oatmeal, barley, farro, couscous, bulgur, cereal, granola, cornmeal, polenta"),
  "Pasta & Noodles": kw("pasta, spaghetti, penne, macaroni, noodle, ramen, udon, soba, vermicelli, lasagna, orzo, gnocchi"),
  "Flour & Baking": kw("flour, sugar, baking soda, baking powder, yeast, cornstarch, cocoa, chocolate chip, vanilla, cake mix, powdered sugar, brown sugar"),
  "Oils & Stocks": kw("oil, olive oil, vegetable oil, sesame oil, stock, broth, bouillon, ghee"),
  "Condiments & Sauces": kw("ketchup, mustard, mayo, mayonnaise, soy sauce, fish sauce, oyster sauce, hoisin, sriracha, hot sauce, salsa, vinegar, dressing, jam, jelly, honey, syrup, gochujang, miso, tahini, peanut butter, nut butter, relish, worcestershire, marinade, sauce"),
  "Nuts": kw("almond, walnut, pecan, cashew, pistachio, peanut, hazelnut, macadamia, pine nut, seed, sunflower seed, chia, flax"),
  "Spices": kw("salt, pepper, cumin, paprika, cinnamon, oregano, thyme, rosemary, turmeric, curry powder, chili powder, cayenne, nutmeg, bay leaf, garlic powder, onion powder, spice, seasoning"),
  "Snacks": kw("chips, crackers, popcorn, pretzel, bar, snack, cookie, cracker"),
  "Dessert": kw("ice cream, candy, chocolate bar, dessert, brownie, pie, cake, pudding, gelato"),
  "Tea & Coffee": kw("tea, coffee, espresso, matcha, chai"),
  "Pre-made meals": kw("frozen meal, leftovers, pre-made, prepared meal, dumpling, pizza, meal kit"),
};
const SHOPPING_TABLE = {
  "Produce": kw("lettuce, spinach, kale, arugula, tomato, onion, garlic, ginger, potato, carrot, celery, pepper, broccoli, cauliflower, cucumber, zucchini, squash, mushroom, avocado, lemon, lime, apple, banana, berry, berries, grape, orange, herb, cilantro, parsley, basil, scallion, leek, cabbage, corn, greens"),
  "Protein": kw("chicken, beef, pork, turkey, lamb, bacon, sausage, ham, steak, ground, salmon, tuna, cod, shrimp, prawn, fish, tofu, tempeh, seitan"),
  "Dairy & Eggs": kw("milk, egg, eggs, cheese, butter, yogurt, cream, sour cream, half and half, cottage cheese, mozzarella, parmesan, cheddar, feta, kefir, oat milk, almond milk, soy milk"),
  "Bakery": kw("bread, bagel, bun, roll, baguette, tortilla, croissant, muffin, pita, naan, brioche"),
  "Frozen": kw("frozen, ice cream, popsicle, frozen pizza, frozen veg, dumpling, edamame"),
  "Pantry & Dry Goods": kw("rice, pasta, noodle, flour, sugar, oats, cereal, canned, beans, lentil, chickpea, stock, broth, oil, spice, salt, quinoa, granola, cornstarch, baking, tomato sauce, coffee, tea"),
  "Condiments & Sauces": kw("ketchup, mustard, mayo, mayonnaise, soy sauce, fish sauce, hot sauce, sriracha, salsa, vinegar, dressing, jam, honey, syrup, gochujang, miso, tahini, peanut butter, sauce, marinade"),
  "Snacks": kw("chips, crackers, popcorn, pretzel, cookie, snack, bar, candy, chocolate, nuts"),
  "Beverages": kw("water, juice, soda, seltzer, beer, wine, kombucha, sparkling, drink, la croix, gatorade"),
  "Household": kw("paper towel, toilet paper, dish soap, detergent, trash bag, cleaner, sponge, foil, plastic wrap, ziploc, napkin, batteries, light bulb, laundry"),
  "Personal Care": kw("shampoo, conditioner, soap, toothpaste, toothbrush, deodorant, lotion, razor, floss, sunscreen, shaving, tampon, pad, vitamin, medicine, band-aid, advil, tylenol"),
};
const PRIORITY = {
  pantry: ["Protein", "Produce", "Pasta & Noodles", "Grains", "Flour & Baking", "Oils & Stocks", "Condiments & Sauces", "Nuts", "Spices", "Tea & Coffee", "Pre-made meals", "Dessert", "Snacks"],
  shopping: ["Produce", "Protein", "Dairy & Eggs", "Bakery", "Frozen", "Condiments & Sauces", "Beverages", "Snacks", "Pantry & Dry Goods", "Household", "Personal Care"],
};
const TABLES = { pantry: PANTRY_TABLE, shopping: SHOPPING_TABLE };
const FALLBACK = { pantry: null, shopping: "Other" };
const SPICE_CAT = { pantry: "Spices", shopping: "Pantry & Dry Goods" };
const RE_PEPPER_SPICE = /\b(black|white|ground)\s+pepper\b|\bpeppercorns?\b|\bred pepper flakes?\b/;
const RE_GREEN_BEAN = /\bgreen beans?\b/;
const RE_FROZEN = /\bfrozen\b/;
const RE_EDAMAME = /\bedamame\b/;
const RE_HOT_DRINK = /\b(coffee|tea|matcha)\b/;
const RE_BOTTLED = /\b(bottled|iced|cold brew|can|cans|drink)\b/;

export function normalise(name) {
  return (name || "").toLowerCase().replace(/’/g, "'").replace(/[^a-z0-9' &-]/g, " ").replace(/\s+/g, " ").trim();
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function pattern(k) {
  return k.length <= 4 ? new RegExp(`(?<![a-z])${esc(k)}(?:e?s)?(?![a-z])`, "g") : new RegExp(`${esc(k)}(?:e?s)?`, "g");
}
export function buildTable(db, options, extra) {
  const table = {};
  for (const [cat, kws] of Object.entries(TABLES[db])) if (!options || options.has(cat)) table[cat] = [...kws];
  for (const [cat, kws] of Object.entries((extra || {}).keywords || {})) {
    if (options && !options.has(cat)) continue;
    (table[cat] = table[cat] || []).push(...kws.filter((k) => typeof k === "string" && k.trim()).map((k) => k.toLowerCase()));
  }
  const out = [];
  for (const [cat, kws] of Object.entries(table)) for (const k of kws) out.push([cat, k, pattern(k)]);
  return out;
}
function overrides(db, n, options) {
  const ok = (c) => (!options || options.has(c) ? c : null);
  if (db === "shopping") {
    if (RE_FROZEN.test(n) || RE_EDAMAME.test(n)) return ok("Frozen");
    if (RE_HOT_DRINK.test(n) && RE_BOTTLED.test(n)) return ok("Beverages");
  }
  if (RE_PEPPER_SPICE.test(n)) return ok(SPICE_CAT[db]);
  if (RE_GREEN_BEAN.test(n)) return ok("Produce");
  return null;
}
function cmp(a, b) { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1; return 0; }
export function classify(name, db, compiled, options, exact) {
  const n = normalise(name);
  if (exact && n in exact && (!options || options.has(exact[n]))) return exact[n];
  const o = overrides(db, n, options);
  if (o) return o;
  const order = PRIORITY[db];
  let best = null;
  for (const [cat, k, pat] of compiled) {
    for (const m of n.matchAll(pat)) {
      const rank = order.includes(cat) ? order.indexOf(cat) : order.length;
      const key = [m.index + m[0].length, k.length, -rank];
      if (!best || cmp(key, best[0]) > 0) best = [key, cat];
    }
  }
  if (best) return best[1];
  const fb = FALLBACK[db];
  return fb && (!options || options.has(fb)) ? fb : null;
}
function summary(decided) {
  const c = {};
  for (const d of decided) c[d] = (c[d] || 0) + 1;
  return Object.entries(c).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k} ${v}`).join(", ");
}
async function readRows(nc, dbId, filter) {
  const rows = [], empty = [];
  for (const p of await nc.queryDatabase(dbId, filter)) {
    const pid = p.id.replace(/-/g, "").toLowerCase();
    if (GHOSTS.has(pid) || p.archived || p.in_trash) continue;
    const item = "Item" in p.properties ? pageValue(p, "Item") : "";
    if (!(item || "").trim()) { empty.push(pid); continue; }
    rows.push({ id: pid, item, category: pageValue(p, "Category") });
  }
  return [rows, empty];
}

export async function run({ nc, log, env, dryRun }) {
  const dbs = { pantry: [PANTRY_DB, "Pantry"], shopping: [SHOPPING_DB, "Shopping List"] };
  const opts = {};
  for (const [key, [dbId, label]] of Object.entries(dbs)) {
    let db;
    try { db = await nc.retrieveDatabase(dbId); } catch (e) { log(`SYNC FAILED: Notion API ${String(e.message).slice(0, 200)}`); return 1; }
    const prop = (db.properties || {}).Category || {};
    if (prop.type !== "select") { log(`SYNC FAILED: schema changed: ${label} Category`); return 1; }
    opts[key] = new Set((prop.select.options || []).map((o) => o.name));
    for (const cat of Object.keys(TABLES[key])) if (!opts[key].has(cat)) log(`${label}: category ${cat} is not an option, dropped from the table`);
  }
  const rawExtra = (await env.STATE.get("config:pantry_extra", "json")) || {};
  const extra = {};
  for (const db of ["pantry", "shopping"]) {
    const sec = rawExtra[db] || {};
    const exact = {};
    for (const [k, v] of Object.entries(sec.exact || {})) if (opts[db].has(v)) exact[normalise(k)] = v;
    extra[db] = { exact, keywords: sec.keywords || {} };
  }
  const results = {};
  for (const [key, [dbId, label]] of Object.entries(dbs)) {
    const compiled = buildTable(key, opts[key], extra[key]);
    let rows, empty;
    try { [rows, empty] = await readRows(nc, dbId); } catch (e) { log(`SYNC FAILED: Notion query failed: ${String(e.message).slice(0, 200)}`); return 1; }
    const blank = rows.filter((r) => !r.category);
    const decided = [], unmatched = [], errors = [];
    for (const r of blank) {
      const cat = classify(r.item, key, compiled, opts[key], extra[key].exact);
      if (cat === null || (key === "shopping" && cat === "Other")) unmatched.push(r.item);
      if (cat === null) continue;
      try { await nc.updatePage(r.id, { Category: toProp("select", cat) }); decided.push(cat); }
      catch (e) { errors.push(`${r.item}: ${String(e.message).slice(0, 200)}`); }
    }
    results[key] = { label, dbId, blank, decided, unmatched, errors, empty };
  }
  const anyBlank = Object.values(results).some((r) => r.blank.length);
  if (!anyBlank) log(TAG + " both databases already fully categorized");
  for (const r of Object.values(results)) {
    let still = r.blank.length - r.decided.length;
    if (!dryRun) {
      try { still = (await readRows(nc, r.dbId, { property: "Category", select: { is_empty: true } }))[0].length; }
      catch (e) { log(`verify query failed for ${r.label}: ${String(e.message).slice(0, 200)}`); }
    }
    if (anyBlank) {
      let line = `${TAG} ${r.label} ${r.blank.length} blank, ${r.decided.length} set (${summary(r.decided)}), ${still} still blank`;
      if (r.errors.length) line += ` (WRITE ERRORS: ${r.errors.length})`;
      log(line);
    }
    if (r.unmatched.length) log(`${r.label} unmatched: ${r.unmatched.join(", ")}`);
    if (r.empty.length) log(`${r.label} skipped empty-title rows: ${r.empty.join(", ")}`);
    for (const e of r.errors) log(e);
  }
  return 0;
}
