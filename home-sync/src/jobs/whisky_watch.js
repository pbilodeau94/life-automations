// whisky-value-watch: well-rated, fairly priced whisky in stock at your local shops.
//  1. refresh the community rating sheets (cached in KV), screen them for value,
//     scrape Norfolk, Gordon's and Federal, build the shortlist
//  2. pick at most 5 bottles with the coded rules
//  3. write or update rows in Whisky Finds (deduped on name + shop among Verdict = New),
//     add one Todoist task, then save the seen state (KV state:whisky-watch).
// Shops come from config SHOPS (Massachusetts bans shipping spirits, hence local shops).
// Never written: Whisky Inventory, the Journal, any shop.
import { fromProp, nyToday, parseCsv, titleOf, toProp, Todoist } from "../lib.js";
import { FEDERAL_URL, federal, fold, get, gordons, norfolk, fetchStats } from "../shops.js";
import { NOTION, WHISKY, SHOPS } from "../config.js";

const FINDS_DB = NOTION.WHISKY_FINDS_DB;
const STATE_KEY = "state:whisky-watch";
const SHOP_LABEL = { norfolk: "Norfolk", gordons: "Gordons", federal: "Federal" };
const SHOP_ORDER = SHOPS;
const MAX_PICKS = 5;
const PRICE_CAP = WHISKY.PRICE_CAP;
export const FINDS_PROPS = { Name: "title", Price: "number", Shop: "select", "Other Shops": "rich_text", "Avg Rating": "number", Raters: "number", Region: "select", "Age Statement": "rich_text", "Cask Strength": "checkbox", Link: "url", Found: "date", Verdict: "select", Notes: "rich_text" };
const FEDERAL_NOTE = "Federal has no product pages; order through the shop directly.";

// ---------------------------------------------------------------- value scan
const SHEETS = {
  global: ["1X1HTxkI6SqsdpNSkSSivMzpxNT-oeTbjFFDdEkXD30o", "1541869741"],
  scotch: ["1DpOUR_95ZnbL8PlCjjA9G-wfQ6CgRPHWoPHTzN8Va4M", "1148485052"],
};
const MIN_RATINGS = WHISKY.MIN_RATINGS, MIN_RATING = WHISKY.MIN_RATING;
const OWNED = WHISKY.OWNED;
const PROFILE = WHISKY.PROFILE;
const bucket = (name) => { const low = name.toLowerCase(); return Object.entries(PROFILE).filter(([, keys]) => keys.some((k) => low.includes(k))).map(([b]) => b); };
const owned = (name) => { const low = name.toLowerCase(); return OWNED.some((o) => low.includes(o)); };
const vmoney = (s) => { const v = parseFloat(String(s || "").replace(/[^0-9.]/g, "")); return Number.isFinite(v) && v > 0 ? v : null; };
const vnum = (s) => { const v = parseFloat(String(s || "").replace(/[^0-9.\-]/g, "")); return Number.isFinite(v) ? v : null; };

/** Sheets are refreshed weekly into KV (sheet:<name>); a failed download keeps the cache. */
async function refreshSheets(env, log, dryRun) {
  for (const [name, [doc, gid]] of Object.entries(SHEETS)) {
    const text = await get(`https://docs.google.com/spreadsheets/d/${doc}/export?format=csv&gid=${gid}`, 90000);
    if (text.length < 500) { log(`REFRESH FAILED: ${name}`); continue; }
    if (!dryRun) await env.STATE.put(`sheet:${name}`, text);
    else await env.STATE.put(`sheet-preview:${name}`, text, { expirationTtl: 3600 });
    log(`${name}: ${text.length} bytes`);
  }
}
async function loadSheets(env, dryRun) {
  const out = new Map();
  const read = async (n) => (dryRun && (await env.STATE.get(`sheet-preview:${n}`))) || (await env.STATE.get(`sheet:${n}`));
  const scotch = await read("scotch");
  if (scotch) for (const row of parseCsv(scotch)) {
    const name = (row["Whisky Name"] || "").trim();
    const rating = vnum(row["Avg Rating"]), n = vnum(row["#Ratings"]), price = vmoney(row["Avg Price Paid"]);
    if (name && rating && n && price) out.set(name.toLowerCase(), { name, rating, n: Math.trunc(n), price, source: "scotch" });
  }
  const glob = await read("global");
  if (glob) {
    const rows = rawCsv(glob);
    const hdr = rows.findIndex((r) => r.length && r[0].trim() === "Whisky Name");
    if (hdr >= 0) for (const r of rows.slice(hdr + 1)) {
      if (r.length < 4) continue;
      const name = r[0].trim(), rating = vnum(r[1]), n = vnum(r[2]), price = vmoney(r[3]);
      if (name && rating && n && price && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), { name, rating, n: Math.trunc(n), price, source: "global" });
    }
  }
  return out;
}
function rawCsv(text) {
  // header-less rows (the global sheet has a preamble above its header)
  text = text.replace(/^﻿/, "");
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(field); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// ---------------------------------------------------------------- shortlist
const STRENGTH = /(cask strength|batch strength|barrel proof|\b(5[3-9]|6[0-9])(\.[0-9])?\s*%|\b1(1[0-9]|2[0-9])(\.[0-9])?\s*proof)/i;
const EXCLUDE = /moonshine|shinesicle|liqueur|cream|flavou?red|apple pie|salted caramel|hard seltzer|cocktail/i;
const STOPWORDS = new Set(["the", "single", "malt", "scotch", "whisky", "whiskey", "islay", "speyside", "highland", "distillery", "year", "old", "yo", "yr", "aged", "cask", "strength", "batch", "ml", "750"]);
const AGE = /\b(\d{1,2})\s*(?:yo|yr|year)/gi;
const ages = (s) => new Set([...String(s || "").matchAll(AGE)].map((m) => m[1]));
const wnorm = (s) => String(s || "").replace(/&#?\w+;/g, " ").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

export async function gather(env, log, dryRun, refresh, seen) {
  if (refresh) await refreshSheets(env, log, dryRun);
  const data = await loadSheets(env, dryRun);
  const qualified = [...data.values()].filter((d) => d.n >= MIN_RATINGS);
  if (qualified.length < 50) throw new Error("sheets look wrong, too few qualified rows");
  const xs = qualified.map((d) => Math.log10(d.price)), ys = qualified.map((d) => d.rating);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
  const denom = xs.reduce((a, x) => a + (x - mx) ** 2, 0) || 1;
  const slope = xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / denom;
  const intercept = my - slope * mx;
  const candidates = [];
  for (const d of qualified) {
    if (d.rating < MIN_RATING || d.price > PRICE_CAP || owned(d.name)) continue;
    const b = bucket(d.name);
    if (!b.length) continue;
    const resid = d.rating - (intercept + slope * Math.log10(d.price));
    if (resid > 1.5) candidates.push({ ...d, buckets: b, residual: Math.round(resid * 100) / 100 });
  }
  candidates.sort((a, b) => b.residual - a.residual);
  const terms = [], seenT = new Set();
  for (const c of candidates.slice(0, 80)) {
    const toks = wnorm(c.name).split(" ");
    for (const t of [toks.slice(0, 2).join(" "), toks[0]]) if (t.length > 4 && !seenT.has(t)) { seenT.add(t); terms.push(t); }
  }
  const stores = {
    norfolk: SHOPS.includes("norfolk") ? await norfolk(terms.slice(0, 24), { pages: 2, withTags: true }) : [],
    gordons: SHOPS.includes("gordons") ? await gordons(["scotch", "whiskey", "private-barrels", "gordons-private-barrel"]) : [],
    federal: SHOPS.includes("federal") ? await federal({ withProducer: false }) : [],
  };
  const shortlist = [], allKeys = new Set();
  for (const [store, items] of Object.entries(stores)) for (const it of items) {
    const name = String(it.name || "").replace(/&#?\w+;/g, "'").trim();
    const price = it.price;
    if (!name || !price || price > PRICE_CAP || !it.in_stock || it.preorder || owned(name) || EXCLUDE.test(name)) continue;
    const buckets = bucket(name);
    if (!buckets.length) continue;
    const key = `${store}|${wnorm(name)}`;
    allKeys.add(key);
    const n = wnorm(name), b = new Set(n.split(" "));
    let best = 0, matchC = null;
    for (const c of candidates) {
      const cn = wnorm(c.name), ctoks = cn.split(" "), a = new Set(ctoks);
      if (!cn || !b.has(ctoks[0])) continue;
      const ac = ages(c.name), an = ages(name);
      if (ac.size && an.size && ![...ac].some((x) => an.has(x))) continue;
      const rest = [...a].filter((t) => t !== ctoks[0]);
      const restHit = rest.filter((t) => b.has(t)).length;
      if (rest.length && !restHit) continue;
      const score = [...a].filter((t) => b.has(t)).length / a.size;
      if (rest.length && restHit < Math.max(1, rest.length - 1)) continue;
      if (score > best) { best = score; matchC = c; }
    }
    const entry = { store, name, price, url: it.url, buckets, cask_strength: STRENGTH.test(name), new_since_last_run: !seen.has(key) };
    if (matchC && best >= 0.7) entry.community = { name: matchC.name, rating: matchC.rating, ratings_count: matchC.n, avg_price_paid: matchC.price, value_residual: matchC.residual, cheaper_than_community_avg: price <= matchC.price };
    shortlist.push(entry);
  }
  const groups = new Map();
  for (const e of shortlist) {
    const toks = wnorm(e.name).split(" ").filter((t) => t && !STOPWORDS.has(t));
    const k = [toks.slice(0, 2).join(" "), [...String(e.name).matchAll(AGE)].map((m) => m[1]).sort().join(","), e.cask_strength].join("\u0001");
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  for (const g of groups.values()) {
    const byShop = {};
    for (const x of g) if (!byShop[x.store] || x.price < byShop[x.store].price) byShop[x.store] = x;
    const prices = Object.values(byShop).map((x) => x.price);
    const low = Math.min(...prices), high = Math.max(...prices);
    for (const e of g) {
      const others = Object.entries(byShop).filter(([st]) => st !== e.store).map(([, x]) => x).sort((a, b) => a.price - b.price);
      e.also_at = others.map((x) => ({ store: x.store, name: x.name, price: x.price, url: x.url }));
      e.cheapest_of_group = e.price <= low;
      e.saving_vs_dearest = others.length ? Math.round((high - e.price) * 100) / 100 : 0;
    }
  }
  shortlist.sort((a, b) => -(a.community ? a.community.value_residual : 0) + (b.community ? b.community.value_residual : 0) || Number(!a.cask_strength) - Number(!b.cask_strength) || a.price - b.price);
  return {
    result: { counts: Object.fromEntries(Object.entries(stores).map(([k, v]) => [k, v.length])), candidates_screened: candidates.length, shortlist_total: shortlist.length, new_this_run: shortlist.filter((e) => e.new_since_last_run).length, first_run: !seen.size, shortlist },
    allKeys,
  };
}

// ---------------------------------------------------------------- picks
const AMERICAN = /\b(bourbon|rye|tennessee|corn whiske?y|wheated)\b/i;
const BOURBON_CASK = /\bbourbon (cask|barrel)s?\b/gi;
const INDIE = /\b(single cask|cask no|cask #|signatory|gordon ?& ?macphail|cadenhead|douglas laing|old particular|hunter laing|sms|scotch malt whisky society|that boutique|thompson bros|single barrel|private (barrel|cask)|store pick)\b/i;
const MISSING_DISTILLERIES = WHISKY.WANT_DISTILLERIES;
const REGION_MAP = [
  ["Islay", ["ardbeg", "laphroaig", "lagavulin", "caol ila", "bowmore", "bruichladdich", "port charlotte", "octomore", "kilchoman", "bunnahabhain"]],
  ["Campbeltown", ["springbank", "longrow", "kilkerran", "glen scotia"]],
  ["Highland", ["glendronach"]],
  ["Speyside", ["glenfarclas", "glenallachie", "aberlour", "tamdhu", "mortlach", "benriach", "macallan"]],
  ["Island", ["talisker", "ledaig", "tobermory", "arran", "highland park"]],
];
const NAME_NOISE = [/\b\d{3,4}\s?ml\b/gi, /\b\d{2}(\.\d+)?\s?%\s*(abv)?/gi, /\b\d{2,3}(\.\d)?\s?proof\b/gi, /\s*[[(](norfolk|gordon'?s|federal)[^\])]*[\])]\s*$/gi];

export function isAmerican(name) {
  if (!WHISKY.NO_AMERICAN) return false;
  if (!AMERICAN.test(name || "")) return false;
  if (new RegExp(BOURBON_CASK.source, "i").test(name || "")) return AMERICAN.test(name.replace(BOURBON_CASK, " "));
  return true;
}
const saneAlsoAt = (e) => (e.also_at || []).filter((x) => 0.5 * e.price <= x.price && x.price <= 2 * e.price);
const savingOf = (e, others) => (others.length ? Math.round((Math.max(...others.map((x) => x.price)) - e.price) * 100) / 100 : 0);
const hasMissing = (name) => MISSING_DISTILLERIES.some((d) => (name || "").toLowerCase().includes(d));
function evaluate(e, firstRun) {
  if (isAmerican(e.name) || !e.cheapest_of_group) return null;
  const others = saneAlsoAt(e), sv = savingOf(e, others), c = e.community;
  const a = !!(c && c.rating >= 88 && c.ratings_count >= 10 && c.value_residual > 0);
  const b = !!(e.cask_strength && e.new_since_last_run && INDIE.test(e.name));
  const cc = !!others.length && sv >= Math.max(10, 0.1 * e.price);
  const ok = firstRun ? a || (b && cc) : a || b || cc;
  if (!ok) return null;
  const missing = hasMissing(e.name);
  return { entry: e, others, saving: sv, a, b, c: cc, missing, score: 3 * a + 2 * b + cc + (missing ? 1 : 0), residual: (c || {}).value_residual || 0 };
}
export function cleanName(name) {
  let s = name || "";
  for (const rx of NAME_NOISE) s = s.replace(rx, " ");
  s = s.replace(/\s+/g, " ").replace(/^[ \-,]+|[ \-,]+$/g, "");
  const letters = [...s].filter((c) => /\p{L}/u.test(c));
  if (letters.length && letters.every((c) => c === c.toUpperCase() && c !== c.toLowerCase())) s = s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (m, p, l) => p + l.toUpperCase());
  return s;
}
function mergeSameNames(shortlist) {
  const groups = new Map();
  for (const e of shortlist) { const k = fold(cleanName(e.name)); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
  for (const g of groups.values()) {
    if (new Set(g.map((e) => e.store)).size < 2) continue;
    const low = Math.min(...g.map((e) => e.price));
    for (const e of g) {
      const have = new Set((e.also_at || []).map((x) => x.store + "|" + x.name));
      const extra = g.filter((x) => x !== e && x.store !== e.store && !have.has(x.store + "|" + x.name)).map((x) => ({ store: x.store, name: x.name, price: x.price, url: x.url }));
      if (!extra.length) continue;
      const best = {};
      for (const x of [...(e.also_at || []), ...extra]) if (!best[x.store] || x.price < best[x.store].price) best[x.store] = x;
      e.also_at = Object.values(best).sort((a, b) => a.price - b.price);
      e.cheapest_of_group = e.cheapest_of_group && e.price <= low;
    }
  }
}
const shopRank = (s) => (SHOP_ORDER.includes(s) ? SHOP_ORDER.indexOf(s) : SHOP_ORDER.length);
export function selectPicks(shortlist, firstRun, limit = MAX_PICKS) {
  mergeSameNames(shortlist);
  const picks = shortlist.map((e) => evaluate(e, firstRun)).filter(Boolean);
  picks.sort((x, y) => y.score - x.score || y.residual - x.residual || shopRank(x.entry.store) - shopRank(y.entry.store));
  const out = [], taken = new Set();
  for (const p of picks) {
    const e = p.entry;
    if (taken.has(e.store + "|" + e.name)) continue;
    out.push(p);
    taken.add(e.store + "|" + e.name);
    for (const x of e.also_at || []) taken.add(x.store + "|" + x.name);
    if (out.length >= limit) break;
  }
  return out;
}
function preferNorfolk(pick) {
  const e = pick.entry;
  if (e.store === "norfolk") return [e.store, e.price, e.url, null];
  const nf = pick.others.filter((x) => x.store === "norfolk" && x.price <= 1.05 * e.price);
  if (!nf.length) return [e.store, e.price, e.url, null];
  const x = nf.reduce((a, b) => (b.price < a.price ? b : a));
  return ["norfolk", x.price, x.url, `${SHOP_LABEL[e.store]} is $${(x.price - e.price).toFixed(2)} cheaper; Norfolk preferred.`];
}
function regionFor(e, options) {
  const low = (e.name || "").toLowerCase();
  for (const [region, keys] of REGION_MAP) if (keys.some((k) => low.includes(k))) return options.has(region) ? region : null;
  if ((e.buckets || []).includes("japanese") && options.has("Japan")) return "Japan";
  return null;
}
const ageText = (name) => { const m = /\b(\d{1,2})\s*(?:yo|yr|year)/i.exec(name || ""); return m ? `${+m[1]} Years` : null; };
function otherShopsText(pick, store, price) {
  const e = pick.entry, best = {};
  for (const x of [{ store: e.store, price: e.price }, ...pick.others]) { if (x.store === store) continue; if (!(x.store in best) || x.price < best[x.store]) best[x.store] = x.price; }
  let text = SHOP_ORDER.filter((s) => s !== store).map((s) => (s in best ? `${SHOP_LABEL[s]} $${best[s].toFixed(2)}` : `${SHOP_LABEL[s]} not stocked`)).join(", ") + ".";
  const vals = Object.values(best);
  if (vals.length) { const dear = Math.max(...vals); if (dear > price) text += ` Saves $${(dear - price).toFixed(2)} vs the dearest.`; }
  return text;
}
function notesText(pick, store, nnote) {
  const e = pick.entry, must = [], rest = [];
  if (nnote) must.push(nnote);
  if (store === "federal") must.push(FEDERAL_NOTE);
  const c = e.community;
  if (c) rest.push(`Community ${c.rating} from ${c.ratings_count} raters, ${c.value_residual >= 0 ? "+" : ""}${c.value_residual.toFixed(1)} above the price curve.`);
  if (e.cask_strength) rest.push("Cask strength.");
  if (e.new_since_last_run) rest.push("New on the shelf this week.");
  if (pick.missing) rest.push("Distillery you want to try.");
  return [...must, ...rest].slice(0, 2).join(" ");
}
function buildProps(pick, regionOptions, today) {
  const e = pick.entry;
  let [store, price, url, nnote] = preferNorfolk(pick);
  if (store === "federal") url = url || FEDERAL_URL;
  const c = e.community || {};
  return [store, {
    Name: toProp("title", cleanName(e.name)), Price: toProp("number", price), Shop: toProp("select", SHOP_LABEL[store]),
    "Other Shops": toProp("rich_text", otherShopsText(pick, store, price)), "Avg Rating": toProp("number", c.rating ?? null),
    Raters: toProp("number", c.ratings_count ?? null), Region: toProp("select", regionFor(e, regionOptions)),
    "Age Statement": toProp("rich_text", ageText(e.name) || ""), "Cask Strength": toProp("checkbox", !!e.cask_strength),
    Link: toProp("url", url), Found: toProp("date", today), Verdict: toProp("select", "New"), Notes: toProp("rich_text", notesText(pick, store, nnote)),
  }];
}

export async function run({ env, nc, log, dryRun }) {
  fetchStats.failed = {};
  const state = (await env.STATE.get(STATE_KEY, "json")) || {};
  const seen = new Set(state.seen || []);
  let g;
  try { g = await gather(env, log, dryRun, true, seen); }
  catch (e) { log(`WHISKY WATCH FAILED: ${e.message}`); return 1; }
  const { result, allKeys } = g;
  const counts = result.counts;
  log(`shops: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}; ${result.candidates_screened} value candidates screened`);
  if (Object.keys(fetchStats.failed).length) log(`shop fetch problems: ${Object.entries(fetchStats.failed).map(([h, w]) => `${h} ${w}`).join(", ")}`);
  if (!Object.values(counts).some(Boolean)) { log("WHISKY WATCH FAILED: all three shops returned 0 products"); return 1; }
  const props = (await nc.retrieveDatabase(FINDS_DB)).properties;
  const bad = Object.entries(FINDS_PROPS).filter(([k, t]) => (props[k] || {}).type !== t).map(([k, t]) => `${k} (${t})`);
  if (bad.length) { log("WHISKY WATCH FAILED: Whisky Finds schema changed, missing or retyped: " + bad.join(", ")); return 1; }
  const shops = new Set(props.Shop.select.options.map((o) => o.name));
  if (Object.values(SHOP_LABEL).some((s) => !shops.has(s))) { log("WHISKY WATCH FAILED: Whisky Finds Shop options missing"); return 1; }
  const regionOptions = new Set(props.Region.select.options.map((o) => o.name));
  const picks = selectPicks(result.shortlist, result.first_run);
  const head = `WHISKY WATCH: ${result.shortlist_total} shortlisted, ${result.new_this_run} new`;
  if (picks.length) {
    const existing = new Map();
    for (const p of await nc.queryDatabase(FINDS_DB, { property: "Verdict", select: { equals: "New" } })) {
      if (p.archived || p.in_trash) continue;
      existing.set(fold(titleOf(p)) + "\u0001" + fromProp(p.properties.Shop), p.id);
    }
    const today = nyToday();
    for (const pick of picks) {
      const [store, pr] = buildProps(pick, regionOptions, today);
      const name = pr.Name.title.length ? pr.Name.title[0].text.content : "";
      log(`pick: ${name} at ${SHOP_LABEL[store]} $${pr.Price.number.toFixed(2)} (score ${pick.score}, reasons ${["a", "b", "c"].filter((r) => pick[r]).join("")})`);
      const key = fold(name) + "\u0001" + SHOP_LABEL[store];
      if (existing.has(key)) await nc.updatePage(existing.get(key), { Price: pr.Price, "Other Shops": pr["Other Shops"], Found: pr.Found });
      else await nc.createPage(FINDS_DB, pr);
    }
    const tc = new Todoist(env.TODOIST_TOKEN, { dryRun, log });
    await tc.addTask(`Whisky watch: ${picks.length} value bottle${picks.length === 1 ? "" : "s"} in stock. See Bottle Finds.`, { due_string: "today" });
  }
  if (dryRun) log("dry run: seen state not saved");
  else {
    const keep = new Set(allKeys);
    const dead = new Set(Object.entries(counts).filter(([, n]) => !n).map(([s]) => s));
    for (const k of seen) if (dead.has(k.split("|")[0])) keep.add(k);
    await env.STATE.put(STATE_KEY, JSON.stringify({ seen: [...keep].sort() }));
  }
  log(`${head}, ${picks.length} notified`);
  return 0;
}
