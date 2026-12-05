// Dining shortlist section on each upcoming Booked trip page: the Wishlist restaurants
// in your Restaurants database whose City matches the trip's first Place.
// The section sits between its heading and a divider and is rewritten each run;
// anything else on the page is left alone.
import { dateRange, fromProp, nyToday, plain, rich, titleOf } from "../lib.js";
import { NOTION } from "../config.js";

const TRAVEL_DB = NOTION.TRAVEL_DB;
const RESTAURANTS_DB = NOTION.RESTAURANTS_DB;
const MARKER = "\u{1F37D}️ Dining shortlist (auto)";
const HEADINGS = ["heading_1", "heading_2", "heading_3"];
const UNSAFE = ["synced_block", "child_database", "child_page"];
const MAX_BLOCKS = 100;

class Unsafe extends Error {}
const norm = (s) => (s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const cityOf = (t) => (t || "").split(",")[0].trim();
const markerKey = (t) => (t || "").replace(/️/g, "").trim();
const isMarker = (b) => HEADINGS.includes(b.type) && markerKey(plain(b[b.type].rich_text)) === markerKey(MARKER);

function findRanges(blocks) {
  const ranges = [];
  let i = 0;
  while (i < blocks.length) {
    if (!isMarker(blocks[i])) { i++; continue; }
    if (blocks[i].has_children) throw new Unsafe("the dining heading is a toggle with content inside");
    let j = i + 1;
    while (j < blocks.length && blocks[j].type !== "divider") j++;
    if (j >= blocks.length) throw new Unsafe("the dining section has no closing divider");
    for (const b of blocks.slice(i, j + 1)) if (UNSAFE.includes(b.type)) throw new Unsafe(`the dining section contains a ${b.type}`);
    ranges.push([i, j]);
    i = j + 1;
  }
  return ranges;
}
const text = (c, bold) => rich(c).map((r) => (bold ? { ...r, annotations: { bold: true } } : r));

function sectionBlocks(city, wishlist) {
  const blocks = [{ object: "block", type: "heading_2", heading_2: { rich_text: text(MARKER) } }];
  if (wishlist.length) {
    blocks.push({ object: "block", type: "paragraph", paragraph: { rich_text: text(`Wishlist for ${city}`, true) } });
    for (const r of wishlist) {
      let rt = [{ type: "mention", mention: { type: "page", page: { id: r.id } } }];
      if (r.cuisine) rt = rt.concat(text(` (${r.cuisine})`));
      if (r.order) rt = rt.concat(text(` order: ${r.order}`));
      blocks.push({ object: "block", type: "bulleted_list_item", bulleted_list_item: { rich_text: rt } });
    }
  } else {
    blocks.push({ object: "block", type: "paragraph", paragraph: { rich_text: text(`No wishlist restaurants for ${city} yet.`) } });
  }
  blocks.push({ object: "block", type: "divider", divider: {} });
  return blocks;
}

export async function run({ nc, log }) {
  const today = nyToday();
  try {
    const booked = await nc.queryDatabase(TRAVEL_DB, { property: "Status", select: { equals: "Booked" } });
    const trips = [];
    for (const p of booked) {
      const [start, end] = dateRange(p.properties.Date);
      if (!start) log(`debug: ${titleOf(p)} has no Date, skipped`);
      else if ((end || start).slice(0, 10) >= today) trips.push(p);
    }
    log(`${trips.length} trips to process`);
    const restaurants = trips.length ? (await nc.queryDatabase(RESTAURANTS_DB)).map((p) => {
      const v = (n) => (n in p.properties ? fromProp(p.properties[n]) : null);
      return { id: p.id, name: v("Name") || "", city: v("City") || "", status: v("Status") || "", cuisine: v("Cuisine") || "", order: (v("What to order") || "").trim() };
    }) : [];
    let processed = 0;
    const skipped = [];
    for (const trip of trips) {
      const name = titleOf(trip) || trip.id;
      processed++;
      const city = cityOf(fromProp(trip.properties.Places) || "");
      if (!city) { skipped.push([name, "Places is empty"]); continue; }
      const key = norm(city);
      const wishlist = restaurants.filter((r) => r.status === "Wishlist" && key && norm(cityOf(r.city)) === key)
        .sort((a, b) => (norm(a.name) < norm(b.name) ? -1 : norm(a.name) > norm(b.name) ? 1 : 0));
      const blocks = sectionBlocks(city, wishlist);
      try {
        if (blocks.length > MAX_BLOCKS) throw new Unsafe(`the section would need ${blocks.length} blocks, over the ${MAX_BLOCKS} per request limit`);
        const existing = await nc.getBlockChildren(trip.id);
        const ranges = findRanges(existing);
        let how;
        if (!ranges.length) {
          await nc.appendBlockChildren(trip.id, blocks);
          how = "appended";
        } else {
          const after = existing[ranges[0][1]].id;
          const doomed = ranges.flatMap(([s, e]) => existing.slice(s, e + 1).map((b) => b.id));
          await nc.write(`insert blocks after ${after} in`, "PATCH", `/blocks/${trip.id}/children`, { children: blocks, after }, { results: [] });
          for (const id of doomed) await nc.deleteBlock(id);
          how = `replaced ${doomed.length} blocks`;
        }
        log(`${name}: ${how}, ${wishlist.length} wishlist restaurants for ${city}`);
      } catch (e) {
        if (e instanceof Unsafe) { skipped.push([name, e.message]); continue; }
        throw e;
      }
    }
    log(`TRIP DINING SYNC: ${processed} trips refreshed`);
    for (const [n, why] of skipped) log(`TRIP DINING SYNC skipped ${n}: ${why}`);
    return 0;
  } catch (e) {
    log(`TRIP DINING SYNC FAILED: ${e.message}`);
    return 1;
  }
}
