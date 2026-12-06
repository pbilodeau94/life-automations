// Shop adapters for the wine and whisky watches: three Massachusetts retailers with public
// product feeds. Write your own adapter returning [{name, price, url, ...}] for your shops,
// and keep requests polite (a few pages, once a week).
// Norfolk: WooCommerce Store API. Gordon's: Shopify collection JSON (trust the
// title, never the handle). Federal: one HTML table of rarities.
export const NORFOLK_API = "https://norfolkwineandspirits.com/wp-json/wc/store/v1/products";
export const FEDERAL_URL = "https://www.federalwine.com/Older_Wines_%26_Rarities/";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const fetchStats = { failed: {} };
/** GET a page as text; "" on failure. Retries rate limits and server errors with backoff. */
export async function get(url, timeoutMs = 60000) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" }, signal: AbortSignal.timeout(timeoutMs) });
      if (r.ok) return await r.text();
      const host = new URL(url).host;
      fetchStats.failed[host] = `HTTP ${r.status}`;
      if (r.status !== 429 && r.status < 500) return "";
      await sleep(Number(r.headers.get("retry-after")) * 1000 || 4000 * (attempt + 1));
    } catch (e) {
      fetchStats.failed[new URL(url).host] = e.name || "network error";
    }
  }
  return "";
}
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** Norfolk search results. pages: how many 100-item pages to read per term. */
export async function norfolk(terms, { pages = 1, withTags = false } = {}) {
  const out = [], seen = new Set();
  for (const t of terms) {
    for (let page = 1; page <= pages; page++) {
      const items = json(await get(`${NORFOLK_API}?search=${encodeURIComponent(t)}&per_page=100&page=${page}`));
      if (!Array.isArray(items) || !items.length) break;
      for (const it of items) {
        if (seen.has(it.id)) continue;
        seen.add(it.id);
        const p = it.prices || {};
        const minor = parseInt(p.currency_minor_unit ?? 2, 10);
        const raw = parseInt(p.price, 10);
        if (!Number.isFinite(raw)) continue;
        const tags = withTags ? (it.tags || []).map((x) => x.name || "").join(" ").toLowerCase() : "";
        out.push({
          store: "norfolk", name: it.name || "", price: Math.round((raw / 10 ** minor) * 100) / 100, url: it.permalink || "",
          in_stock: withTags ? !!it.is_in_stock : it.is_in_stock !== false,
          preorder: tags.includes("preorder") || tags.includes("pre-order"),
        });
      }
      if (items.length < 100) break;
    }
    if (withTags) await sleep(400);
  }
  return out;
}

export async function gordons(collections) {
  const out = [], seen = new Set();
  for (const coll of collections) {
    for (let page = 1; page <= 5; page++) {
      const data = json(await get(`https://www.gordonswine.com/collections/${coll}/products.json?limit=250&page=${page}`));
      const prods = (data && data.products) || [];
      if (!prods.length) break;
      for (const pr of prods) {
        if (seen.has(pr.handle)) continue;
        seen.add(pr.handle);
        const v = (pr.variants || [{}])[0] || {};
        const price = parseFloat(v.price);
        if (!Number.isFinite(price)) continue;
        out.push({ store: "gordons", name: pr.title || "", price, url: `https://www.gordonswine.com/products/${pr.handle}`, in_stock: v.available !== false && v.available !== undefined ? !!v.available : true, preorder: false });
      }
    }
  }
  return out;
}

const FED_ROW = /<tr><td>([^<]{3,120})<\/td><td>([^<]*)<\/td><td>\s*([0-9]+)\s*<\/td><td>[^<]*<\/td><td>\$([0-9,]+(?:\.[0-9]{2})?)<\/td><\/tr>/gi;
/** withProducer: wine style (producer prefixed to the name); else whisky style. */
export async function federal({ withProducer = true } = {}) {
  const html = await get(FEDERAL_URL);
  const out = [];
  for (const m of html.matchAll(FED_ROW)) {
    const price = parseFloat(m[4].replace(/,/g, ""));
    if (!Number.isFinite(price)) continue;
    const qty = parseInt(m[3], 10);
    out.push({
      store: "federal", name: withProducer ? `${m[2]} ${m[1]}`.trim() : m[1].trim(),
      producer: m[2].trim().replace(/^~/, "").trim(), price, qty, url: FEDERAL_URL, in_stock: qty > 0, preorder: false,
    });
  }
  return out;
}

export function fold(s) {
  s = String(s || "").replace(/[’‘]/g, "'").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return s.replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}
