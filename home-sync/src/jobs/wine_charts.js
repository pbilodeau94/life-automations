// Wine Charts data.json, pushed to the data gist the Notion "Wine Charts" embed reads.
// Reads only the CellarTracker
// exports wine-cellar keeps in KV (Bottles, List, Consumed, Purchase, Tag).
import { ctGet, nyStamp, nyToday, parseCsv } from "../lib.js";
import { pushGist } from "../gist.js";
import { GISTS } from "../config.js";

const DATA_GIST = GISTS.WINE;
const MAX_AGE_H = 48;
const fnum = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : 0; };
const inum = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? Math.trunc(x) : 0; };
function parseDate(v) {
  v = (v || "").trim();
  let m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return { y: +m[3], m: +m[1], d: +m[2] };
  m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
}
const quarter = (d) => `${d.y} Q${Math.floor((d.m - 1) / 3) + 1}`;
const monthKey = (d) => `${d.y}-${String(d.m).padStart(2, "0")}`;
function styleGroup(t) {
  t = t || "";
  if (t.includes("Sparkling")) return "Sparkling";
  if (t.includes("Sweet") || t.includes("Dessert") || t.includes("Fortified") || t.includes("Off-dry")) return "Sweet & fortified";
  if (t.startsWith("Red")) return "Red";
  if (t.startsWith("White")) return "White";
  return "Other";
}
const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
// Counter.most_common: by count desc, ties keep first-seen order
const mostCommon = (o) => Object.entries(o).map((e, i) => [e[0], e[1], i]).sort((a, b) => b[1] - a[1] || a[2] - b[2]).map((e) => [e[0], e[1]]);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function build({ bottles, inv, consumed, purchases, tags }, today, updated) {
  const thisYear = +today.slice(0, 4);
  const cellar = bottles.filter((b) => b.BottleState === "1");
  const pending = bottles.filter((b) => b.BottleState === "-1");
  const styles = {}, regions = {}, vintages = {};
  for (const b of cellar) {
    inc(styles, styleGroup(b.Type));
    const country = b.Country || "Unknown", region = b.Region || "";
    inc(regions, region && region !== "Unknown" ? region : country);
    const v = b.Vintage;
    inc(vintages, ["1000", "1001", "", "9999"].includes(v) ? "NV" : v);
  }
  const win = { ready: 0, aging: 0, past: 0, unknown: 0 };
  const ready = [];
  for (const r of inv) {
    const qty = inum(r.Quantity);
    if (qty <= 0) continue;
    const begin = inum(r.BeginConsume), end = inum(r.EndConsume);
    if (!begin && !end) win.unknown += qty;
    else if (begin && begin > thisYear) win.aging += qty;
    else if (end && end < thisYear) win.past += qty;
    else { win.ready += qty; ready.push({ wine: r.Wine, vintage: r.Vintage, qty, end: end || null }); }
  }
  ready.sort((a, b) => (a.end || 9999) - (b.end || 9999) || cmp(a.wine, b.wine));
  const cellarValue = inv.reduce((a, r) => a + fnum(r.Valuation) * inum(r.Quantity), 0);
  const consQ = {};
  let consThisYear = 0;
  for (const c of consumed) {
    const d = parseDate(c.Consumed);
    if (!d) continue;
    const q = quarter(d);
    consQ[q] = consQ[q] || { Drank: 0, Tasted: 0, Gifted: 0, Other: 0, value: 0 };
    const st = ["Drank", "Tasted", "Gifted"].includes(c.ShortType) ? c.ShortType : "Other";
    consQ[q][st]++;
    consQ[q].value += fnum(c.Value);
    if (d.y === thisYear) consThisYear++;
  }
  const purQ = {};
  let totalSpend = 0, unpriced = 0;
  for (const p of purchases) {
    const d = parseDate(p.PurchaseDate);
    if (!d) continue;
    const q = quarter(d), qty = inum(p.Quantity), price = fnum(p.Price);
    purQ[q] = purQ[q] || { bottles: 0, spend: 0, unpriced: 0 };
    purQ[q].bottles += qty;
    if (price > 0) { purQ[q].spend += price * qty; totalSpend += price * qty; }
    else { purQ[q].unpriced += qty; unpriced += qty; }
  }
  const flow = {};
  for (const p of purchases) {
    const d = parseDate(p.DeliveryDate) || parseDate(p.PurchaseDate);
    if (d && p.Delivered === "True") { const k = monthKey(d); flow[k] = flow[k] || { in: 0, out: 0 }; flow[k].in += inum(p.Quantity); }
  }
  for (const c of consumed) {
    const d = parseDate(c.Consumed);
    if (d) { const k = monthKey(d); flow[k] = flow[k] || { in: 0, out: 0 }; flow[k].out++; }
  }
  let running = 0;
  const flowOut = Object.keys(flow).sort().map((m) => { running += flow[m].in - flow[m].out; return { m, in: flow[m].in, out: flow[m].out, size: running }; });
  const top = (o, n) => {
    const items = mostCommon(o), out = items.slice(0, n).map((e) => ({ label: e[0], n: e[1] }));
    const tail = items.slice(n).reduce((a, e) => a + e[1], 0);
    if (tail) out.push({ label: "Other", n: tail });
    return out;
  };
  const vintageRows = Object.keys(vintages).filter((k) => k !== "NV").sort((a, b) => +a - +b).map((y) => ({ label: y, n: vintages[y] }));
  if (vintages.NV) vintageRows.push({ label: "NV", n: vintages.NV });
  return {
    updated,
    summary: {
      in_cellar: cellar.length, incoming: pending.length, distinct_wines: inv.filter((r) => inum(r.Quantity) > 0).length,
      cellar_value: Math.round(cellarValue), consumed_total: consumed.length, consumed_this_year: consThisYear,
      wishlist: tags.filter((t) => t.ListName === "Wishlist" || t.ListName === "*Wishlist").length,
      spend_recorded: Math.round(totalSpend), unpriced_bottles: unpriced,
    },
    styles: mostCommon(styles).map((e) => ({ label: e[0], n: e[1] })),
    regions: top(regions, 8),
    vintages: vintageRows,
    windows: win,
    ready_soonest: ready.slice(0, 8),
    consumption: Object.keys(consQ).sort().map((q) => ({ q, Drank: consQ[q].Drank, Tasted: consQ[q].Tasted, Gifted: consQ[q].Gifted, Other: consQ[q].Other, value: Math.round(consQ[q].value) })),
    purchases: Object.keys(purQ).sort().map((q) => ({ q, bottles: purQ[q].bottles, spend: Math.round(purQ[q].spend), unpriced: purQ[q].unpriced })),
    flow: flowOut,
  };
}

export async function run({ env, log, dryRun }) {
  const t = {};
  for (const [k, name] of [["bottles", "Bottles"], ["inv", "List"], ["consumed", "Consumed"], ["purchases", "Purchase"], ["tags", "Tag"]]) {
    const v = await ctGet(env, name);
    if (!v) { log(`WINE CHARTS FAILED: no ${name} export in KV (wine-cellar keeps it)`); return 1; }
    if (v.ageH > MAX_AGE_H) { log(`WINE CHARTS FAILED: ${name} export is ${Math.round(v.ageH)} h old`); return 1; }
    t[k] = parseCsv(v.text);
  }
  const out = build(t, nyToday(), nyStamp().slice(0, 16));
  const s = out.summary;
  log(`data.json: ${s.in_cellar} in cellar, ${s.incoming} incoming, ${s.consumed_total} consumed, ${t.purchases.length} purchase rows, value $${s.cellar_value.toLocaleString("en-US")}`);
  await pushGist(env, DATA_GIST, "data.json", JSON.stringify(out), { dryRun, log });
  return 0;
}
