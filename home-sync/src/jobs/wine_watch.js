// wine-wishlist-watch: CellarTracker wishlist wines showing up at your local shops.
//  1. scrape Norfolk, Gordon's and Federal; match against the wishlist in the
//     Tag export wine-cellar keeps in KV
//  2. pick at most 5 wines with the coded rules
//  3. write or update rows in Wine Finds (deduped on name + shop among Verdict = New),
//     add one Todoist task, then save the seen-price state (KV state:wine-watch).
// Only Massachusetts retailers (MGL c.138 s.19F). Never written: Wine Wishlist, CellarTracker.
import { ctGet, fromProp, nyToday, parseCsv, titleOf, toProp, Todoist } from "../lib.js";
import { federal, fold, gordons, norfolk, fetchStats } from "../shops.js";
import { NOTION, SHOPS } from "../config.js";

const WISHLIST_DB = NOTION.WINE_WISHLIST_DB;
const FINDS_DB = NOTION.WINE_FINDS_DB;
const STATE_KEY = "state:wine-watch";
const SHOP_LABEL = { norfolk: "Norfolk", gordons: "Gordons", federal: "Federal" };
const SHOP_ORDER = SHOPS;
const MAX_PICKS = 5;
const TAGS_MAX_AGE_H = 7 * 24;
export const FINDS_PROPS = { Name: "title", Vintage: "number", Price: "number", Shop: "select", "Other Shops": "rich_text", "Wishlist Price": "number", "Match Confidence": "select", "Vintage Confirmed": "checkbox", Link: "url", Found: "date", Verdict: "select", Notes: "rich_text" };
const NV_CODES = ["1000", "1001"];
const HALF = /\b(375\s?ml|half[- ]bottle|demi)\b/i;
const YEAR = /\b(19[5-9]\d|20[0-4]\d)\b/g;
const VINT = /\b(19[5-9]\d|20[0-2]\d)\b/g;
const GORDONS_COLLECTIONS = ["wine", "red-wine", "white-wine", "burgundy", "bordeaux", "champagne-sparkling", "italy", "rhone"];
const STOP = new Set(("chateau domaine dom de du des la le les der the and et fils pere cellars vineyards vineyard wines winery family cuvee grand cru 1er premier vin di della cantina bodega fattoria estate tenuta bodegas weingut azienda agricola société societe lda wine red white rose 750ml 750 ml btl bottle old vines reserve reserva riserva superiore classico selection special vintage brut sec nv " +
  "cabernet sauvignon merlot pinot noir blanc bianco gris grigio chardonnay riesling syrah shiraz grenache zinfandel malbec sangiovese nebbiolo tempranillo gamay viognier semillon chenin muscat gewurztraminer carignan mourvedre petit verdot franc barbera dolcetto aligote " +
  "napa valley sonoma bordeaux burgundy bourgogne chablis meursault puligny montrachet chassagne vosne romanee gevrey chambertin morgon fleurie beaujolais hermitage chateauneuf pape rhone alsace loire muscadet sevre maine sancerre pouilly fume sauternes barsac medoc pauillac margaux estephe julien emilion pomerol graves montalcino brunello chianti barolo barbaresco etna priorat rioja ribera duero mosel rheingau pfalz mendoza uco bandol provence palette chinon savigny beaune nuits saint st howell mountain oakville rutherford coast county california italy france spain argentina germany austria portugal greece bulgaria mantinia santenay corton richebourg tache echezeaux").split(" "));

// ---------------------------------------------------------------- helper (matching)
export function hnorm(s) {
  s = String(s || "").replace(/&#?\w+;/g, " ");
  const map = { é: "e", è: "e", ê: "e", â: "a", à: "a", ç: "c", ô: "o", û: "u", î: "i", ä: "a", ö: "o", ü: "u" };
  s = s.replace(/[éèêâàçôûîäöü]/g, (c) => map[c]);
  return s.toLowerCase().replace(/[^a-z0-9 ]/g, " ");
}
const tokens = (s) => new Set(hnorm(s).split(/\s+/).filter((t) => t && !STOP.has(t) && t.length > 2));

export function wishlist(tagRows) {
  const out = [];
  for (const r of tagRows) {
    if ((r.ListName || "").trim().toLowerCase() !== "wishlist") continue;
    let v = (r.Vintage || "").trim();
    if (v === "1001") v = "NV";
    const name = (r.Wine || "").trim();
    if (!name) continue;
    const sig = hnorm(name).split(/\s+/).filter((t) => t && !STOP.has(t) && t.length > 2);
    out.push({ vintage: v, name, tokens: new Set(sig), producer: sig.slice(0, 2) });
  }
  return out;
}
export function searchTerms(wl) {
  const seen = new Set(), terms = [];
  for (const w of wl) for (const t of hnorm(w.name).split(/\s+/).filter((t) => t && !STOP.has(t) && t.length > 3).slice(0, 2)) if (!seen.has(t)) { seen.add(t); terms.push(t); }
  return terms;
}
export function match(wl, items) {
  const hits = [];
  for (const it of items) {
    if (!it.in_stock) continue;
    const n = it.name || "";
    const itok = tokens(n);
    if (!itok.size) continue;
    const ivint = new Set([...n.matchAll(VINT)].map((m) => m[1]));
    for (const w of wl) {
      if (!w.producer.length || !w.producer.some((p) => itok.has(p))) continue;
      const shared = [...w.tokens].filter((t) => itok.has(t));
      if (shared.length < Math.max(2, Math.min(2, w.tokens.size))) continue;
      if (shared.length / w.tokens.size < 0.5) continue;
      let same = null;
      if (!["", "NV"].includes(w.vintage) && ivint.size) { same = ivint.has(w.vintage); if (!same) continue; }
      hits.push({ wish: `${w.vintage} ${w.name}`, store: it.store, listing: n, price: it.price, url: it.url, shared_tokens: shared.sort(), vintage_confirmed: !!same, name_coverage: Math.round((shared.length / w.tokens.size) * 100) / 100 });
    }
  }
  return hits;
}
function mergePrices(prev, now, counts) {
  const out = { ...now };
  const dead = new Set(Object.entries(counts).filter(([, n]) => !n).map(([s]) => s));
  for (const [k, v] of Object.entries(prev || {})) if (dead.has(k.split("|")[0]) && !(k in out)) out[k] = v;
  return out;
}
export async function gather(tagRows, seenPrices) {
  const wl = wishlist(tagRows);
  const items = [], counts = {};
  for (const [label, fn] of [["norfolk", () => norfolk(searchTerms(wl))], ["gordons", () => gordons(GORDONS_COLLECTIONS)], ["federal", () => federal({ withProducer: true })]].filter(([l]) => SHOPS.includes(l))) {
    let got = [];
    try { got = await fn(); } catch { got = []; }
    counts[label] = got.length;
    items.push(...got);
  }
  const hits = match(wl, items);
  const byWine = new Map();
  for (const h of hits) { if (!byWine.has(h.wish)) byWine.set(h.wish, []); byWine.get(h.wish).push(h); }
  for (const g of byWine.values()) {
    const low = Math.min(...g.map((x) => x.price));
    for (const h of g) {
      h.also_at = [...g].sort((a, b) => a.price - b.price).filter((x) => x !== h).map((x) => ({ store: x.store, listing: x.listing, price: x.price, url: x.url }));
      h.cheapest = h.price <= low;
    }
  }
  const neu = [], drops = [], nowPrices = {};
  for (const h of hits) {
    const key = `${h.store}|${hnorm(h.listing)}`;
    nowPrices[key] = h.price;
    const old = seenPrices[key];
    h.new_since_last_run = old === undefined;
    if (old === undefined) neu.push(h);
    else if (h.price < old - 0.01) { h.previous_price = old; h.price_drop = Math.round((old - h.price) * 100) / 100; drops.push(h); }
  }
  hits.sort((a, b) => b.name_coverage - a.name_coverage || Number(!a.vintage_confirmed) - Number(!b.vintage_confirmed));
  return { result: { wishlist_count: wl.length, counts, match_total: hits.length, new_this_run: neu.length, price_drops: drops.length, first_run: !Object.keys(seenPrices).length, matches: hits, drops }, nowPrices, mergePrices };
}

// ---------------------------------------------------------------- job logic
function splitWish(wish) {
  const i = (wish || "").indexOf(" ");
  let vintage = (i < 0 ? wish : wish.slice(0, i)).trim();
  const name = (i < 0 ? "" : wish.slice(i + 1)).trim();
  if (NV_CODES.includes(vintage)) vintage = "NV";
  return [vintage, name];
}
const stripTitleVintage = (t) => String(t || "").trim().replace(/\s+(\d{4}|NV)\s*$/i, "");
function wishKey(name, vintage) { const v = String(vintage || "").trim().toUpperCase(); return fold(name) + "\u0001" + (["", "NV", ...NV_CODES].includes(v) ? "NV" : v); }
function parseMoney(text) {
  if (text == null) return null;
  if (typeof text === "number") return text;
  const m = String(text).match(/\d[\d,]*(?:\.\d+)?/);
  if (!m) return null;
  const v = parseFloat(m[0].replace(/,/g, ""));
  return Number.isFinite(v) && v > 0 ? v : null;
}
const confidence = (c) => (c >= 0.9 ? "Exact" : c >= 0.7 ? "Likely" : "Check");
const clearlyCheaper = (price, wp) => !!wp && price <= wp - Math.max(5, 0.1 * wp);
function candidateFor(matches) {
  const cheap = matches.filter((m) => m.cheapest);
  const pool = cheap.length ? cheap : matches;
  const rank = (m) => (SHOP_ORDER.includes(m.store) ? SHOP_ORDER.indexOf(m.store) : 9);
  return [...pool].sort((a, b) => (b.name_coverage || 0) - (a.name_coverage || 0) || rank(a) - rank(b))[0];
}
export function selectPicks(matches, drops, wishPrices, firstRun, limit = MAX_PICKS) {
  const byWine = new Map();
  for (const m of matches) { if (m.in_stock === false) continue; if (!byWine.has(m.wish)) byWine.set(m.wish, []); byWine.get(m.wish).push(m); }
  const dropBy = new Map();
  for (const d of drops) if ((d.price_drop || 0) >= 15) { const cur = dropBy.get(d.wish); if (!cur || d.price_drop > cur.price_drop) dropBy.set(d.wish, d); }
  const picks = [];
  for (const [wish, group] of byWine) {
    const c = candidateFor(group);
    const [vintage, name] = splitWish(wish);
    const wp = wishPrices.get(wishKey(name, vintage)) ?? null;
    const cov = c.name_coverage || 0;
    let a = cov >= 0.9;
    if (firstRun && !c.vintage_confirmed) a = false;
    const b = dropBy.has(wish);
    const cc = cov >= 0.9 && clearlyCheaper(c.price, wp);
    if (!(a || b || cc)) continue;
    picks.push({ match: c, a, b, c: cc, drop: dropBy.get(wish) || null, wishlist_price: wp });
  }
  picks.sort((x, y) => Number(!x.b) - Number(!y.b) || Number(!x.c) - Number(!y.c) || Number(!x.a) - Number(!y.a) || (y.match.name_coverage || 0) - (x.match.name_coverage || 0));
  return picks.slice(0, limit);
}
const money = (v) => (v != null ? `$${v.toFixed(2)}` : "?");
function otherShopsText(m, wp, wstore) {
  const best = {};
  for (const x of m.also_at || []) { if (x.store === m.store) continue; if (!(x.store in best) || x.price < best[x.store]) best[x.store] = x.price; }
  const parts = SHOP_ORDER.filter((s) => s !== m.store).map((s) => (s in best ? `${SHOP_LABEL[s]} ${money(best[s])}` : `${SHOP_LABEL[s]} not stocked`));
  let text = parts.join(", ") + ".";
  text += wp ? ` Wishlist (${(wstore || "").trim() || "Total Wine"}) ${money(wp)}.` : " No wishlist price recorded.";
  return text;
}
function notesText(m, wishVintage, drop) {
  const listing = m.listing || "", clauses = [];
  if (!m.vintage_confirmed) clauses.push("Listing title has no vintage.");
  const years = new Set([...listing.matchAll(YEAR)].map((x) => x[1]));
  if (years.size && !["", "NV"].includes(wishVintage) && !years.has(wishVintage)) clauses.push("Different vintage listed.");
  if (HALF.test(listing)) clauses.push("Half bottle.");
  if ((m.name_coverage || 0) < 0.9) clauses.push(`Possibly a different cuvee (listing: '${listing}').`);
  if (drop) {
    let s = `Price down ${money(drop.price_drop)} from ${money(drop.previous_price)}`;
    if (drop.store !== m.store) s += ` at ${SHOP_LABEL[drop.store] || drop.store}`;
    clauses.push(s + ".");
  }
  if (!clauses.length) clauses.push(`Listing: '${listing}'.`);
  return clauses.join(" ");
}
function buildProps(pick, wstore, today) {
  const m = pick.match;
  const [vintage, name] = splitWish(m.wish);
  const props = {
    Name: toProp("title", name), Vintage: toProp("number", /^\d+$/.test(vintage) ? +vintage : null), Price: toProp("number", m.price),
    Shop: toProp("select", SHOP_LABEL[m.store]), "Other Shops": toProp("rich_text", otherShopsText(m, pick.wishlist_price, wstore)),
    "Match Confidence": toProp("select", confidence(m.name_coverage || 0)), "Vintage Confirmed": toProp("checkbox", !!m.vintage_confirmed),
    Link: toProp("url", m.url), Found: toProp("date", today), Verdict: toProp("select", "New"), Notes: toProp("rich_text", notesText(m, vintage, pick.drop)),
  };
  if (pick.wishlist_price) props["Wishlist Price"] = toProp("number", pick.wishlist_price);
  return props;
}

export async function run({ env, nc, log, dryRun }) {
  fetchStats.failed = {};
  const tag = await ctGet(env, "Tag");
  if (!tag) { log("WINE WATCH FAILED: no Tag export in KV (wine-cellar keeps it)"); return 1; }
  if (tag.ageH > TAGS_MAX_AGE_H) { log(`WINE WATCH FAILED: CellarTracker export is ${Math.round(tag.ageH / 24)} days old`); return 1; }
  const state = (await env.STATE.get(STATE_KEY, "json")) || {};
  const { result, nowPrices } = await gather(parseCsv(tag.text), state.prices || {});
  const counts = result.counts;
  log(`shops: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}; wishlist ${result.wishlist_count} wines`);
  if (Object.keys(fetchStats.failed).length) log(`shop fetch problems: ${Object.entries(fetchStats.failed).map(([h, w]) => `${h} ${w}`).join(", ")}`);
  if (!result.wishlist_count) { log("WINE WATCH FAILED: wishlist is empty, the CellarTracker export looks wrong"); return 1; }
  if (!Object.values(counts).some(Boolean)) { log("WINE WATCH FAILED: all three shops returned 0 listings"); return 1; }

  const props = (await nc.retrieveDatabase(FINDS_DB)).properties;
  const bad = Object.entries(FINDS_PROPS).filter(([k, t]) => (props[k] || {}).type !== t).map(([k, t]) => `${k} (${t})`);
  if (bad.length) { log("WINE WATCH FAILED: Wine Finds schema changed, missing or retyped: " + bad.join(", ")); return 1; }
  const shops = new Set(props.Shop.select.options.map((o) => o.name));
  const missing = Object.values(SHOP_LABEL).filter((s) => !shops.has(s));
  if (missing.length) { log("WINE WATCH FAILED: Wine Finds Shop options missing: " + missing.sort().join(", ")); return 1; }

  const wishDb = new Map();
  for (const p of await nc.queryDatabase(WISHLIST_DB)) {
    if (p.archived || p.in_trash) continue;
    let vintage = fromProp(p.properties.Vintage);
    if (typeof vintage === "number") vintage = String(Math.trunc(vintage));
    wishDb.set(wishKey(stripTitleVintage(titleOf(p)), vintage || ""), [parseMoney(fromProp(p.properties.Price)), fromProp(p.properties.Store) || ""]);
  }
  const picks = selectPicks(result.matches, result.drops, new Map([...wishDb].map(([k, v]) => [k, v[0]])), result.first_run);
  const head = `WINE WATCH: ${result.match_total} matched, ${result.new_this_run} new, ${result.price_drops} price drops`;
  if (picks.length) {
    const existing = new Map();
    for (const p of await nc.queryDatabase(FINDS_DB, { property: "Verdict", select: { equals: "New" } })) {
      if (p.archived || p.in_trash) continue;
      existing.set(fold(titleOf(p)) + "\u0001" + fromProp(p.properties.Shop), p.id);
    }
    const today = nyToday();
    for (const pick of picks) {
      const m = pick.match;
      const [vintage, name] = splitWish(m.wish);
      const wstore = (wishDb.get(wishKey(name, vintage)) || [null, ""])[1];
      const pr = buildProps(pick, wstore, today);
      const key = fold(name) + "\u0001" + SHOP_LABEL[m.store];
      log(`pick: ${vintage} ${name} at ${SHOP_LABEL[m.store]} ${money(m.price)} (coverage ${(m.name_coverage || 0).toFixed(2)}, reasons ${["a", "b", "c"].filter((r) => pick[r]).join("")})`);
      if (existing.has(key)) await nc.updatePage(existing.get(key), { Price: pr.Price, "Other Shops": pr["Other Shops"], Found: pr.Found });
      else await nc.createPage(FINDS_DB, pr);
    }
    const tc = new Todoist(env.TODOIST_TOKEN, { dryRun, log });
    await tc.addTask(`Wine watch: ${picks.length} wishlist wine${picks.length === 1 ? "" : "s"} in stock. See Bottle Finds.`, { due_string: "today" });
  }
  if (dryRun) log("dry run: seen-price state not saved");
  else await env.STATE.put(STATE_KEY, JSON.stringify({ prices: mergePrices(state.prices || {}, nowPrices, counts) }));
  log(`${head}, ${picks.length} notified`);
  return 0;
}
