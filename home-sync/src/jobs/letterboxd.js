// Daily Letterboxd -> Notion Movies & TV sync: your diary RSS, films and watchlist pages.
// Workers have no XML parser, so the RSS feed is read with regexes.
import { fromProp, toProp } from "../lib.js";
import { NOTION, LETTERBOXD_USER, JUSTWATCH_LOOKUP, JUSTWATCH_COUNTRY } from "../config.js";

const DB_ID = NOTION.MOVIES_DB;
const USER = LETTERBOXD_USER;
const RSS_URL = `https://letterboxd.com/${USER}/rss/`;
const listUrl = (list) => `https://letterboxd.com/${USER}/${list}/`;
const filmUrl = (slug) => `https://letterboxd.com/film/${slug}/`;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const JUSTWATCH_URL = "https://apis.justwatch.com/graphql";

const GENRE_DIRECT = { action: "Action", adventure: "Adventure", animation: "Animation", comedy: "Comedy", crime: "Crime", documentary: "Documentary", drama: "Drama", fantasy: "Fantasy", horror: "Horror", romance: "Romance", "science-fiction": "Sci-Fi", thriller: "Thriller", war: "War" };
const GENRE_FALLBACK = { mystery: "Thriller", history: "Drama", music: "Drama", western: "Action" };
const PROVIDER_MAP = {
  "netflix": "Netflix", "netflix standard with ads": "Netflix", "netflix basic with ads": "Netflix",
  "amazon prime video": "Prime Video", "amazon prime video with ads": "Prime Video", "prime video": "Prime Video",
  "max": "Max", "hbo max": "Max", "hulu": "Hulu", "disney plus": "Disney+", "disney+": "Disney+",
  "apple tv plus": "Apple TV+", "apple tv+": "Apple TV+", "apple tv": "Apple TV+",
  "paramount plus": "Paramount+", "paramount+": "Paramount+", "paramount plus essential": "Paramount+", "paramount plus premium": "Paramount+",
  "peacock": "Peacock", "peacock premium": "Peacock", "peacock premium plus": "Peacock",
  "criterion channel": "Criterion Channel", "the criterion channel": "Criterion Channel", "mubi": "Mubi",
};
const JUSTWATCH_QUERY = "query GetSearchTitles($country: Country!, $language: Language!, $first: Int!, $searchTitlesFilter: TitleFilter) { popularTitles(country: $country, first: $first, filter: $searchTitlesFilter) { edges { node { objectType content(country: $country, language: $language) { title originalReleaseYear } offers(country: $country, platform: WEB) { monetizationType package { clearName } } } } } }";

export function unescapeHtml(s) {
  return String(s || "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}
const filmSlug = (url) => { const m = /\/film\/([^/?#]+)/.exec(String(url || "").trim().toLowerCase()); return m ? m[1] : null; };
const normalizeUrl = (url) => { const s = filmSlug(url); return s ? filmUrl(s) : null; };
const cdata = (s) => (s || "").replace(/^\s*<!\[CDATA\[/, "").replace(/\]\]>\s*$/, "");

export function parseRss(xml) {
  const out = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const body = m[1];
    const tag = (name) => { const r = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(body); return r ? unescapeHtml(cdata(r[1])).trim() : null; };
    const guid = tag("guid") || "";
    if (!(guid.startsWith("letterboxd-watch-") || guid.startsWith("letterboxd-review-"))) continue;
    const year = tag("letterboxd:filmYear");
    const rating = tag("letterboxd:memberRating");
    const desc = (() => { const r = /<description>([\s\S]*?)<\/description>/.exec(body); return r ? cdata(r[1]) : ""; })();
    const poster = /<img[^>]+src="([^"]+)"/.exec(desc);
    out.push({
      guid,
      title: tag("letterboxd:filmTitle") || "",
      year: year && /^\d+$/.test(year) ? +year : null,
      watched: tag("letterboxd:watchedDate"),
      rating: rating ? parseFloat(rating) : null,
      url: normalizeUrl(tag("link") || ""),
      poster: poster ? unescapeHtml(poster[1]) : null,
    });
  }
  return out;
}
function parseItemName(name) {
  name = unescapeHtml(name || "").trim();
  const m = /^(.*?)\s*\((\d{4})\)$/.exec(name);
  return m ? [m[1], +m[2]] : [name, null];
}
function parseListPage(html, list) {
  const films = [], seen = new Set();
  for (const [tag] of html.matchAll(/<(?:div|li)\b[^>]*data-(?:target-link|item-slug|film-slug)=[^>]*>/g)) {
    let m = /data-target-link="\/film\/([^/"]+)\/"/.exec(tag);
    let slug = m ? m[1] : null;
    if (!slug) { m = /data-(?:item|film)-slug="([^"]+)"/.exec(tag); slug = m ? m[1] : null; }
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const nm = /data-item-name="([^"]*)"/.exec(tag);
    const [title, year] = nm ? parseItemName(nm[1]) : [null, null];
    films.push({ slug: slug.toLowerCase(), title, year });
  }
  const pages = new Set([...html.matchAll(new RegExp(`href="/${USER}/${list}/page/(\\d+)/"`, "g"))].map((x) => +x[1]));
  return [films, pages];
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function meta(html, prop) {
  for (const re of [new RegExp(`<meta[^>]+property="${esc(prop)}"[^>]+content="([^"]*)"`), new RegExp(`<meta[^>]+content="([^"]*)"[^>]+property="${esc(prop)}"`)]) {
    const m = re.exec(html);
    if (m) return unescapeHtml(m[1]);
  }
  return null;
}
function parseFilmPage(html) {
  let [title, year] = parseItemName(meta(html, "og:title") || "");
  if (year === null) { const m = /href="\/films\/year\/(\d{4})\/"/.exec(html); year = m ? +m[1] : null; }
  const poster = /"image":"(https:\/\/a\.ltrbxd\.com\/resized\/[^"]*)"/.exec(html);
  const genres = [];
  for (const m of html.matchAll(/href="\/films\/genre\/([a-z0-9-]+)\/"/g)) if (!genres.includes(m[1])) genres.push(m[1]);
  return { title: title || null, year, poster: poster ? poster[1].replace(/\\\//g, "/") : null, cover: meta(html, "og:image"), genres };
}
function pickGenre(slugs, options) {
  for (const table of [GENRE_DIRECT, GENRE_FALLBACK]) for (const g of slugs) { const o = table[g]; if (o && options.includes(o)) return o; }
  return null;
}
function streamingFromOffers(offers, options) {
  const found = new Set();
  for (const o of offers || []) {
    if ((o.monetizationType || "").toUpperCase() !== "FLATRATE") continue;
    const opt = PROVIDER_MAP[((o.package || {}).clearName || "").trim().toLowerCase()];
    if (opt && options.includes(opt)) found.add(opt);
  }
  return options.filter((o) => found.has(o));
}
async function httpGet(url) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    return [r.status, r.status === 200 ? await r.text() : ""];
  } catch (e) { return [null, e.message]; }
}
async function justwatch(title, year) {
  try {
    const r = await fetch(JUSTWATCH_URL, {
      method: "POST", headers: { "User-Agent": UA, "Content-Type": "application/json" },
      body: JSON.stringify({ operationName: "GetSearchTitles", variables: { country: JUSTWATCH_COUNTRY, language: "en", first: 5, searchTitlesFilter: { searchQuery: title } }, query: JUSTWATCH_QUERY }),
      signal: AbortSignal.timeout(10000),
    });
    const edges = (await r.json()).data.popularTitles.edges;
    const want = (title || "").trim().toLowerCase();
    for (const e of edges || []) {
      const c = (e.node || {}).content || {};
      if ((c.title || "").trim().toLowerCase() === want && c.originalReleaseYear === year) return e.node.offers || [];
    }
    return [];
  } catch { return null; }
}
const titleKey = (t, y) => `${(t || "").trim().toLowerCase()}|${y}`;

export async function run({ nc, log }) {
  const schema = await nc.retrieveDatabase(DB_ID);
  const opts = (n) => { const p = schema.properties[n]; return p[p.type].options.map((o) => o.name); };
  const genres = opts("Genre"), services = opts("Streaming On");
  const rows = [], byExt = new Map(), byUrl = new Map(), byTitle = new Map();
  const index = (r) => {
    if (r.ext && !byExt.has(r.ext.trim())) byExt.set(r.ext.trim(), r);
    const nu = normalizeUrl(r.url);
    if (nu && !byUrl.has(nu)) byUrl.set(nu, r);
    if (r.title) { const k = titleKey(r.title, typeof r.year === "number" ? Math.trunc(r.year) : null); if (!byTitle.has(k)) byTitle.set(k, r); }
  };
  const add = (r) => { rows.push(r); index(r); };
  for (const p of await nc.queryDatabase(DB_ID)) {
    if (p.archived || p.in_trash) continue;
    const pr = p.properties;
    add({ id: p.id, title: fromProp(pr.Title) || "", status: fromProp(pr.Status), ext: fromProp(pr["External ID"]) || "", url: fromProp(pr["Letterboxd URL"]) || "", watch: fromProp(pr["Watch Date"]), rating: fromProp(pr.Rating), year: fromProp(pr.Year) });
  }
  log(`Notion: ${rows.length} rows, ${genres.length} genre options, ${services.length} streaming options`);
  const match = ({ ext, url, title, year }) => {
    if (ext && byExt.has(ext)) return [byExt.get(ext), "id"];
    const nu = url ? normalizeUrl(url) : null;
    if (nu && byUrl.has(nu)) return [byUrl.get(nu), "url"];
    if (title && year && byTitle.has(titleKey(title, year))) return [byTitle.get(titleKey(title, year)), "title"];
    return [null, null];
  };
  let created = 0, flipped = 0, filled = 0, jwDown = false;
  const flip = async (row) => {
    await nc.updatePage(row.id, { Status: toProp("select", "Watched") });
    row.status = "Watched"; flipped++;
    log(`FLIPPED: ${row.title} Watchlist -> Watched`);
  };
  const fill = async (row, it) => {
    const props = {}, names = [];
    if (!row.ext && it.guid) { props["External ID"] = toProp("rich_text", it.guid); row.ext = it.guid; names.push("External ID"); }
    if (!row.url && it.url) { props["Letterboxd URL"] = toProp("url", it.url); row.url = it.url; names.push("Letterboxd URL"); }
    if (!row.watch && it.watched) { props["Watch Date"] = toProp("date", it.watched); row.watch = it.watched; names.push("Watch Date"); }
    if ((row.rating === null || row.rating === undefined) && it.rating !== null && it.rating !== undefined) { props.Rating = toProp("number", it.rating); row.rating = it.rating; names.push("Rating"); }
    if ((row.year === null || row.year === undefined) && it.year) { props.Year = toProp("number", it.year); row.year = it.year; names.push("Year"); }
    if (names.length) { await nc.updatePage(row.id, props); index(row); filled++; log(`FILLED: ${row.title} (${names.join(", ")})`); }
  };
  const create = async (status, title, year, url, { guid, watched, rating, poster, slug } = {}) => {
    let page = {};
    if (slug) {
      const [st, text] = await httpGet(filmUrl(slug));
      if (st !== 200) log(`film page ${slug} returned HTTP ${st}, creating without genre or images`);
      else page = parseFilmPage(text);
    }
    title = title || page.title || slug;
    year = year || page.year;
    const genre = pickGenre(page.genres || [], genres);
    const props = { Title: toProp("title", title), Status: toProp("select", status), "Letterboxd URL": toProp("url", url) };
    if (guid) props["External ID"] = toProp("rich_text", guid);
    if (watched) props["Watch Date"] = toProp("date", watched);
    if (rating !== null && rating !== undefined) props.Rating = toProp("number", rating);
    if (year) props.Year = toProp("number", year);
    if (genre) props.Genre = toProp("select", genre); else log(`GENRE BLANK: ${title}`);
    let streaming = [];
    if (status === "Watchlist" && JUSTWATCH_LOOKUP) {
      const offers = await justwatch(title, year);
      if (offers === null) { if (!jwDown) { log("JUSTWATCH UNAVAILABLE: Streaming On left blank for new watchlist rows"); jwDown = true; } }
      else { streaming = streamingFromOffers(offers, services); if (streaming.length) props["Streaming On"] = toProp("multi_select", streaming); }
    }
    const res = await nc.createPage(DB_ID, props, { icon: poster || page.poster, cover: page.cover });
    add({ id: res.id, title, status, ext: guid || "", url: url || "", watch: watched, rating: rating ?? null, year: year || null });
    created++;
    const extra = [];
    if (genre) extra.push(genre);
    if (streaming.length) extra.push("on " + streaming.join(", "));
    log(`CREATED: ${title} (${year || "?"}) [${status}]${extra.length ? " " + extra.join("; ") : ""}`);
  };

  const [st, xml] = await httpGet(RSS_URL);
  if (st !== 200) { log(`SYNC FAILED: RSS HTTP ${st}`); return 1; }
  const items = parseRss(xml);
  log(`RSS: ${items.length} diary items`);
  for (const it of items) {
    const [row, how] = match(it);
    if (!row) { await create("Watched", it.title, it.year, it.url, { guid: it.guid, watched: it.watched, rating: it.rating, poster: it.poster, slug: filmSlug(it.url) }); continue; }
    if (how === "title") log(`MATCHED BY TITLE: ${it.title} (${it.year})`);
    if (row.status === "Watchlist") await flip(row);
    await fill(row, it);
  }
  for (const list of ["films", "watchlist"]) {
    const films = [];
    let page = 1, ok = true;
    for (;;) {
      const [s, text] = await httpGet(listUrl(list) + (page > 1 ? `page/${page}/` : ""));
      if (s !== 200) { log(`SYNC PARTIAL: ${list} page ${page} HTTP ${s}, list skipped, RSS results kept`); ok = false; break; }
      const [got, linked] = parseListPage(text, list);
      if (page === 1 && !got.length) { log(`SYNC PARTIAL: ${list} page 1 parsed 0 films, page layout may have changed`); ok = false; break; }
      films.push(...got);
      if (!linked.has(page + 1)) break;
      page++;
    }
    if (!ok) continue;
    log(`Letterboxd ${list}: ${films.length} films`);
    for (const f of films) {
      const url = filmUrl(f.slug);
      const [row, how] = match({ url, title: f.title, year: f.year });
      if (row && how === "title") log(`MATCHED BY TITLE: ${f.title} (${f.year})`);
      if (list === "films") {
        if (!row) await create("Watched", f.title, f.year, url, { slug: f.slug });
        else if (row.status === "Watchlist") await flip(row);
      } else if (!row) {
        await create("Watchlist", f.title, f.year, url, { slug: f.slug });
      }
    }
  }
  const w = rows.filter((r) => r.status === "Watched").length, l = rows.filter((r) => r.status === "Watchlist").length;
  if (created + flipped + filled === 0) log(`Movies in sync: ${w} Watched, ${l} Watchlist, no changes`);
  else log(`Movies: ${created} created, ${flipped} flipped, ${filled} filled; now ${w} Watched, ${l} Watchlist`);
  return 0;
}
