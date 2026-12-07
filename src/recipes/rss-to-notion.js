// rss-to-notion: add each new item of an RSS or Atom feed as a row in a Notion database.
// Works with Letterboxd diaries, Goodreads shelves, podcasts, blogs, YouTube channels,
// GitHub releases, anything with a feed. Rows are only added, never changed or deleted.
//
// options:
//   feed       feed URL
//   database   Notion database id
//   key        the property that identifies an item (default: the title property); a row whose
//              key already exists is skipped, so items you added by hand are not duplicated
//   map        property -> what to put in it. Values:
//              "title" | "link" | "date" | "guid" | "summary" | "image" | any feed tag, e.g. "letterboxd:memberRating"
//              default: { <title property>: "title" }
//   only       optional regex: only items whose guid or link matches
//   cover      true to use the item's first image as the page cover
import { schemaOf, prop, titleProp, val } from "../core/schema.js";

export function unescape(s) {
  return String(s || "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}
const cdata = (s) => (s || "").replace(/^\s*<!\[CDATA\[/, "").replace(/\]\]>\s*$/, "");
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** RSS <item> and Atom <entry> into plain objects. Workers have no XML parser, so this uses regexes. */
export function parseFeed(xml) {
  const out = [];
  for (const m of xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
    const body = m[2];
    const tag = (name) => { const r = new RegExp(`<${esc(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(name)}>`).exec(body); return r ? unescape(cdata(r[1])).trim() : null; };
    const atomLink = /<link\b[^>]*href="([^"]+)"/.exec(body);
    const summary = (() => { const r = /<(description|summary|content)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/.exec(body); return r ? cdata(r[2]) : ""; })();
    const img = /<img[^>]+src="([^"]+)"/.exec(unescape(summary)) || /<media:thumbnail[^>]+url="([^"]+)"/.exec(body) || /<enclosure[^>]+url="([^"]+\.(?:jpe?g|png|webp)[^"]*)"/.exec(body);
    const raw = tag("pubDate") || tag("published") || tag("updated") || tag("dc:date");
    const t = raw ? Date.parse(raw) : NaN;
    out.push({
      tag, title: tag("title") || "", link: tag("link") || (atomLink ? unescape(atomLink[1]) : ""),
      guid: tag("guid") || tag("id") || tag("link") || "", date: Number.isNaN(t) ? null : new Date(t).toISOString(),
      summary: unescape(summary.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 1900), image: img ? unescape(img[1]) : null,
    });
  }
  return out;
}

const pick = (item, what) => (["title", "link", "date", "guid", "summary", "image"].includes(what) ? item[what] : item.tag(what));

export async function run(ctx, o) {
  const { notion, log, state } = ctx;
  if (!notion) throw new Error("needs NOTION_TOKEN");
  const r = await fetch(o.feed, { headers: { "User-Agent": "Mozilla/5.0 (notion-automation-kit)" } });
  if (!r.ok) throw new Error(`feed HTTP ${r.status}`);
  let items = parseFeed(await r.text());
  if (o.only) { const re = new RegExp(o.only); items = items.filter((i) => re.test(i.guid) || re.test(i.link)); }
  const schema = await schemaOf(notion, o.database);
  const tp = titleProp(schema), key = o.key || tp, map = o.map || { [tp]: "title" };
  const keyFrom = map[key] || "title";
  const seen = new Set(await state.get("seen", []));
  const fresh = items.filter((i) => !seen.has(i.guid));
  if (!fresh.length) { log(`RSS: nothing new in ${items.length} items`); return 0; }
  const existing = new Set((await notion.queryDatabase(o.database)).map((p) => String(val(p, key) ?? "").trim().toLowerCase()).filter(Boolean));
  let added = 0, dupes = 0;
  for (const item of fresh.reverse()) { // oldest first, so the database reads in order
    const k = String(pick(item, keyFrom) ?? "").trim().toLowerCase();
    if (k && existing.has(k)) { dupes++; seen.add(item.guid); continue; }
    const props = {};
    for (const [p, what] of Object.entries(map)) { const v = pick(item, what); if (v !== null && v !== undefined && v !== "") props[p] = prop(schema, p, v); }
    await notion.createPage(o.database, props, { cover: o.cover && item.image ? item.image : undefined });
    existing.add(k); seen.add(item.guid); added++;
    log(`added: ${item.title}`);
  }
  await state.put("seen", [...seen].slice(-500));
  log(`RSS: ${added} added, ${dupes} already in Notion, ${items.length} in feed`);
  return 0;
}
