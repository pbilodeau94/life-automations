// Smoke test: runs every job (in preview) and one evening interview against a fake
// Notion, Todoist and Letterboxd, so wiring and runtime errors show up before deploy.
// Usage: npm test   (no network, no tokens needed)
import { NOTION } from "../src/config.js";

const T = (s) => ({ type: "title", title: [{ plain_text: s, text: { content: s } }] });
const R = (s) => ({ type: "rich_text", rich_text: s ? [{ plain_text: s, text: { content: s } }] : [] });
const S = (s) => ({ type: "select", select: s ? { name: s } : null });
const N = (n) => ({ type: "number", number: n });
const D = (s, e) => ({ type: "date", date: s ? { start: s, end: e || null } : null });
const U = (u) => ({ type: "url", url: u });
const sel = (...o) => ({ type: "select", select: { options: o.map((name) => ({ name })) } });
const page = (id, properties) => ({ object: "page", id, properties, created_time: "2026-12-04T13:00:00.000Z" });
const soon = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
const DBS = {
  [NOTION.SHOPPING_DB]: { schema: { Status: sel("To Buy", "In Cart", "Bought", "Skipped"), Category: sel("Produce", "Protein", "Other", "Dairy & Eggs") },
    rows: [page("aaaa1111aaaa1111aaaa1111aaaa1111", { Item: T("Milk"), Qty: R("2"), Store: S("Any"), Status: S("To Buy"), Note: R(""), Category: S(null) })] },
  [NOTION.PANTRY_DB]: { schema: { "Stock Level": sel("Stocked", "Low", "Out"), Category: sel("Produce", "Protein", "Spices") },
    rows: [page("bbbb", { Item: T("Black pepper"), "Stock Level": S("Low"), Category: S(null) })] },
  [NOTION.TRAVEL_DB]: { rows: [page("t1", { Name: T("Toronto trip"), Status: S("Booked"), Date: D(soon, soon), Places: R("Toronto, Canada") })] },
  [NOTION.MOVIES_DB]: { schema: { Genre: sel("Drama", "Thriller"), "Streaming On": { type: "multi_select", multi_select: { options: [{ name: "Netflix" }] } } },
    rows: [page("m1", { Title: T("Michael Clayton"), Status: S("Watchlist"), "External ID": R(""), "Letterboxd URL": U(null), "Watch Date": D(null), Rating: N(null), Year: N(2007), Genre: S("Thriller") })] },
  [NOTION.JOURNAL_DB]: { rows: [page("j1", { Name: T(""), Date: D(null), Type: S("Daily") })] },
  [NOTION.INBOX_DB]: { rows: [] },
  [NOTION.MEAL_DB]: { schema: { Home: { type: "multi_select", multi_select: { options: [{ name: "A" }, { name: "B" }] } }, Meal: sel("Breakfast", "Lunch", "Dinner"), Restaurant: { type: "relation", relation: { database_id: NOTION.RESTAURANTS_DB } } },
    rows: [page("mp1", { Name: T("Dinner · x"), Date: D(soon), Meal: S("Dinner"), Home: { type: "multi_select", multi_select: [] }, Notes: R(""), Restaurant: { type: "relation", relation: [] }, Archived: { type: "checkbox", checkbox: false } })] },
  [NOTION.CALENDAR_DB]: { rows: [page("e1", { Name: T("Dinner with Sam"), Date: D(soon + "T19:00:00.000-05:00"), Status: S("On Calendar"), "All Day": { type: "checkbox", checkbox: false } })] },
  [NOTION.READING_DB]: { rows: [page("r1", { Title: T("Dune"), Author: R("Frank Herbert"), Status: S("Finished"), Rating: N(5), "Page Count": N(687), "Date Finished": D(new Date().toISOString().slice(0, 10)) })] },
  [NOTION.BUY_DB]: { rows: [page("c1", { Name: T("Lamp"), Price: N(12.5) })] },
  [NOTION.RESTAURANTS_DB]: { rows: [page("re1", { Name: T("Alo"), City: R("Toronto"), Status: S("Wishlist"), Cuisine: S("French"), "What to order": R("tasting menu") })] },
};
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
const rss = `<rss><channel><item><link>https://letterboxd.com/someone/film/michael-clayton/</link><guid>letterboxd-review-1</guid><letterboxd:watchedDate>2025-07-05</letterboxd:watchedDate><letterboxd:filmTitle>Michael Clayton</letterboxd:filmTitle><letterboxd:filmYear>2007</letterboxd:filmYear><letterboxd:memberRating>5.0</letterboxd:memberRating><description><![CDATA[x]]></description></item></channel></rss>`;
const key = (id) => Object.keys(DBS).find((k) => k.replace(/-/g, "") === id.replace(/-/g, ""));
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const p = decodeURIComponent(u.pathname);
  if (u.host === "api.notion.com") {
    let m;
    if ((m = /databases\/([^/]+)\/query/.exec(p))) return json({ results: (DBS[key(m[1])] || { rows: [] }).rows, has_more: false });
    if ((m = /databases\/([^/]+)$/.exec(p))) return json({ object: "database", properties: (DBS[key(m[1])] || {}).schema || {} });
    if (/blocks\/[^/]+\/children/.test(p)) return json({ results: [], has_more: false });
    return json({ object: "page", id: "new" });
  }
  if (u.host === "api.todoist.com") {
    if (p.endsWith("/projects")) return json({ results: [{ id: "p1", name: "Groceries" }] });
    if (p.endsWith("/tasks") && (init.method || "GET") === "GET") return json({ results: [{ id: "t9", content: "Eggs", added_at: "2030-01-01T00:00:00Z" }] });
    return json({ id: "t1" });
  }
  if (u.host === "letterboxd.com") return new Response(p.endsWith("/rss/") ? rss : `<li data-target-link="/film/arrival/" data-item-name="Arrival (2016)"></li>`, { status: 200 });
  if (u.host === "api.github.com") return json({ id: "g", files: {} });
  if (u.host === "apis.justwatch.com") return json({ data: { popularTitles: { edges: [] } } });
  throw new Error("unexpected fetch " + url);
};
const kv = new Map();
const env = {
  NOTION_TOKEN: "x", TODOIST_TOKEN: "x", GITHUB_GIST_TOKEN: "x", SETUP_KEY: "k", INTERVIEW_TOKEN: "i", LIVE_JOBS: "",
  STATE: { get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => kv.set(k, v) },
};
kv.set("state:shopping", JSON.stringify({ watermark: "2026-01-01T00:00:00Z", map: {}, dropped: [] }));
const w = (await import("../src/index.js")).default;
let failed = 0;
const st0 = await (await w.fetch(new Request("https://x/status?key=k"), env)).json();
const WINE = ["wine-cellar", "wine-quarter", "wine-charts", "wine-watch", "whisky-watch"]; // see wine_mock_test.js
for (const j of Object.keys(st0.jobs).filter((n) => !WINE.includes(n))) {
  const t = await (await w.fetch(new Request(`https://x/run?job=${j}&key=k`), env)).text();
  const bad = /rc=1|ERROR/.test(t);
  if (bad) failed++;
  console.log(`---- ${j} ${bad ? "FAILED" : "ok"}\n${t.split("\n").slice(-8).join("\n")}`);
}
const q = await (await w.fetch(new Request("https://x/interview/question?token=i"), env)).json();
const ans = await w.fetch(new Request("https://x/interview?token=i", { method: "POST", body: JSON.stringify({ mood: "Good", happened: "Long ride", answer: "Sleeping fine", question: q.question }) }), env);
const reply = await ans.text();
if (ans.status !== 200) failed++;
console.log(`---- evening-interview ${ans.status === 200 ? "ok" : "FAILED"}: question "${q.question}" -> ${reply}`);
const bad = await w.fetch(new Request("https://x/interview/question?token=wrong"), env);
if ((await bad.json()).error !== "bad_token") failed++;
console.log(failed ? `${failed} FAILED` : "all ok");
process.exit(failed ? 1 : 0);
