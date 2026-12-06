// Smoke test for the CellarTracker and shop jobs against fake services.
// Usage: node test/wine_mock_test.js   (part of npm test)
import { NOTION } from "../src/config.js";
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
const csv = (rows) => rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(",")).join("\n");
const CT = {
  List: csv([["iWine", "Quantity", "Pending", "Size", "Valuation", "Vintage", "Wine", "Producer", "Color", "Category", "Type", "Varietal", "MasterVarietal", "Country", "Region", "SubRegion", "Appellation", "BeginConsume", "EndConsume", "CT"],
    ["101", "3", "0", "750ml", "85", "2016", "Château Lynch-Bages", "Château Lynch-Bages", "Red", "Dry", "Red", "Red Bordeaux Blend", "Red Bordeaux Blend", "France", "Bordeaux", "Médoc", "Pauillac", "2026", "2045", "93.1"],
    ["102", "1", "0", "750ml", "40", "2021", "Ridge Lytton Springs", "Ridge", "Red", "Dry", "Red", "Zinfandel", "Zinfandel", "USA", "California", "Sonoma County", "Dry Creek Valley", "2024", "2035", "92"]]),
  Tag: csv([["iWine", "ListName", "Vintage", "Wine", "Producer", "Color", "Country", "Region", "Store", "Price", "Note"],
    ["201", "Wishlist", "2019", "Domaine Tempier Bandol Rouge", "Domaine Tempier", "Red", "France", "Provence", "", "", ""],
    ["101", "Drink Soon", "2016", "Château Lynch-Bages", "Château Lynch-Bages", "Red", "France", "Bordeaux", "", "", ""]]),
  Consumed: csv([["iConsumed", "iWine", "Type", "ShortType", "Consumed", "ConsumedYear", "ConsumedQuarter", "Value", "Size", "Vintage", "Wine", "Color", "Category", "Country", "Region", "MasterVarietal", "ConsumptionNote"],
    ["301", "103", "Drank from my cellar", "Drank", "11/20/2026", "2026", "Q4", "55", "750ml", "2015", "Barolo Brunate", "Red", "Dry", "Italy", "Piedmont", "Nebbiolo", "with friends"],
    ["302", "104", "Drank from my cellar", "Drank", "8/02/2026", "2026", "Q3", "30", "750ml", "2022", "Sancerre", "White", "Dry", "France", "Loire Valley", "Sauvignon Blanc", ""]]),
  Notes: csv([["iNote", "iWine", "Vintage", "Wine", "TastingDate", "Rating", "TastingNotes"], ["401", "103", "2015", "Barolo Brunate", "11/20/2026", "94", "Roses, tar."]]),
  Purchase: csv([["iPurchase", "iWine", "PurchaseDate", "DeliveryDate", "Delivered", "StoreName", "Price", "Currency", "Quantity", "Remaining", "Size", "Vintage", "Wine", "Color", "Country", "Region"],
    ["501", "101", "10/01/2026", "10/15/2026", "True", "Gordon's", "95", "USD", "3", "3", "750ml", "2016", "Château Lynch-Bages", "Red", "France", "Bordeaux"],
    ["502", "105", "11/28/2026", "", "False", "Norfolk", "0", "USD", "2", "2", "750ml", "2022", "Ridge Monte Bello", "Red", "USA", "California"]]),
  Availability: csv([["iWine", "Available", "Vintage", "Wine", "Linear", "Bell", "Early", "Late", "Fast", "TwinPeak", "Simple", "Quantity"], ["101", "0.8", "2016", "Château Lynch-Bages", "1", "1", "1", "1", "1", "1", "1", "3"]]),
  Bottles: csv([["iWine", "Barcode", "BottleState", "Vintage", "Wine", "Type", "Country", "Region", "Location", "Bin"],
    ["101", "1", "1", "2016", "Château Lynch-Bages", "Red", "France", "Bordeaux", "Cellar", ""],
    ["101", "2", "1", "2016", "Château Lynch-Bages", "Red", "France", "Bordeaux", "Cellar", ""],
    ["102", "3", "1", "2021", "Ridge Lytton Springs", "Red", "USA", "California", "Cellar", ""],
    ["105", "4", "-1", "2022", "Ridge Monte Bello", "Red", "USA", "California", "", ""]]),
};
const norfolkItems = [
  { id: 1, name: "Domaine Tempier Bandol Rouge 2019", permalink: "https://norfolkwineandspirits.com/p/tempier", prices: { price: "6499", currency_minor_unit: 2 }, is_in_stock: true, tags: [] },
  { id: 2, name: "Springbank 12 Year Cask Strength", permalink: "https://norfolkwineandspirits.com/p/sb12", prices: { price: "12999", currency_minor_unit: 2 }, is_in_stock: true, tags: [] },
];
const gordonsProducts = [{ title: "Ardbeg Uigeadail", handle: "ardbeg-uig", variants: [{ price: "89.99", available: true }] }];
const federalHtml = `<table><tr><td>Bandol Rouge 2019</td><td>Domaine Tempier</td><td> 2 </td><td>750</td><td>$70.00</td></tr></table>`;
const filler = Array.from({ length: 80 }, (_, i) => `Filler Malt ${i},${(80 + (i % 15)).toFixed(1)},${40 + i},$${50 + i * 3}`).join("\n");
const globalSheet = `Preamble,,,\nWhisky Name,Rating,Ratings,Price\nArdbeg Uigeadail,89.5,120,$90\nSpringbank 12 Year Cask Strength,90.1,95,$120\n${filler}\n`;
const scotchSheet = `Whisky Name,Avg Rating,#Ratings,Avg Price Paid\nArdbeg Uigeadail,89.5,140,$88\n${filler.replace(/Filler/g, "Scotch Filler")}\n`;
const { FINDS_PROPS: WINE_FINDS } = await import("../src/jobs/wine_watch.js");
const { FINDS_PROPS: WHISKY_FINDS } = await import("../src/jobs/whisky_watch.js");
const schemaOf = (m) => Object.fromEntries(Object.entries(m).map(([k, t]) => [k, { type: t, [t]: t.includes("select") ? { options: ["Norfolk", "Gordons", "Federal", "New", "High", "Medium", "Low"].map((name) => ({ name })) } : {} }]));
const SCHEMAS = { [NOTION.WINE_FINDS_DB]: schemaOf(WINE_FINDS), [NOTION.WHISKY_FINDS_DB]: schemaOf(WHISKY_FINDS) };
const sel = (o) => ({ type: "select", select: { options: o.map((name) => ({ name })) } });
const GENERIC = { Quarter: sel(["2026 Q4"]), Year: sel([]), Color: sel([]), Style: sel([]), How: sel([]), Store: sel([]), Size: sel([]), Region: sel([]), Country: sel([]) };
const seen = new Set();
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const u = new URL(url);
  seen.add(u.host);
  if (u.host === "api.notion.com") {
    if (/databases\/[^/]+\/query/.test(u.pathname)) return json({ results: [], has_more: false });
    const dm = /databases\/([^/]+)$/.exec(u.pathname);
    if (dm) return json({ object: "database", properties: SCHEMAS[decodeURIComponent(dm[1])] || GENERIC });
    if (/blocks\/[^/]+\/children/.test(u.pathname)) return json({ results: ["🍷 Cellar snapshot: old", "📦 Arriving soon: old"].map((t, i) => ({ id: "q" + i, type: "quote", quote: { rich_text: [{ type: "text", plain_text: t, text: { content: t } }] } })), has_more: false });
    if (u.pathname === "/v1/search") return json({ results: [], has_more: false });
    return json({ object: "page", id: "new" });
  }
  if (u.host === "api.todoist.com") return json({ id: "t1", results: [] });
  if (u.host === "www.cellartracker.com") return new Response(CT[u.searchParams.get("Table")] || "", { headers: { "content-type": "text/csv; charset=utf-8" } });
  if (u.host === "norfolkwineandspirits.com") return json(u.searchParams.get("page") === "1" ? norfolkItems : []);
  if (u.host === "www.gordonswine.com") return json({ products: u.searchParams.get("page") === "1" ? gordonsProducts : [] });
  if (u.host === "www.federalwine.com") return new Response(federalHtml);
  if (u.host === "docs.google.com") return new Response(url.includes("gid=0") ? scotchSheet : globalSheet);
  if (u.host === "api.github.com") return json({ id: "g", files: {} });
  throw new Error("unexpected fetch " + url);
};
const kv = new Map();
const env = {
  NOTION_TOKEN: "x", TODOIST_TOKEN: "x", GITHUB_GIST_TOKEN: "x", SETUP_KEY: "k", LIVE_JOBS: "", CT_USERNAME: "u", CT_PASSWORD: "p",
  STATE: { get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => kv.set(k, v) },
};
const w = (await import("../src/index.js")).default;
const jobs = [["wine-cellar", ""], ["wine-quarter", "&force=1"], ["wine-charts", ""], ["wine-watch", ""], ["whisky-watch", ""]];
let failed = 0;
for (const [j, extra] of jobs) {
  const r = await w.fetch(new Request(`https://x/run?job=${j}&key=k${extra}`), env);
  const t = await r.text();
  const bad = /rc=1|ERROR|FAILED/.test(t);
  if (bad) failed++;
  console.log(`---- ${j} ${bad ? "FAILED" : "ok"}\n${t.split("\n").slice(-14).join("\n")}`);
}
console.log("hosts:", [...seen].join(" "), "| ct keys:", [...kv.keys()].filter((k) => k.startsWith("ct:")).length, "| failed:", failed);
process.exitCode = failed ? 1 : 0;
