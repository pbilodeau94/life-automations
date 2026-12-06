// 🗓️ Meal Plan: archive past rows, seed 7 Dinner rows, fill Home/Notes/Restaurant.
//
// A value you set by hand wins. This job fills Home only when it is empty, may only
// untick a person the evidence says is out, and fills Notes and Restaurant only when
// they are empty. It never writes Day, Recipe or any other database.
//
// Reservation emails: the parser is here, but mail access on Cloudflare is not set
// up yet (plug a mail reader into fetchReservations). Until then the job runs on calendar and trip evidence,
// which counts as a successful run on its own.
import { fromProp, nyToday, titleOf, toProp, TZ } from "../lib.js";
import { NOTION, HOUSEHOLD, WORK_WORDS, HOME_AIRPORT, HOME_CITY_WORDS } from "../config.js";

const TAG = "MEAL PLAN SYNC";
const MEAL_DB = NOTION.MEAL_DB;
const CAL_DB = NOTION.CALENDAR_DB;
const TRAVEL_DB = NOTION.TRAVEL_DB;
const PEOPLE = HOUSEHOLD.map((h) => h.key);
const TRIP_MARK = "Booked trip from Notion Travel Plans";
const DOT = " · ";
const NY = TZ;
const words = (list) => new RegExp(`\\b(${list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i");

const RE_MEAL = /\b(dinner|supper|reservation|resy|opentable|tock|drinks|cocktails|happy hour|wedding|reception|gala|banquet|rehearsal dinner|tasting menu)\b/i;
const RE_ALLDAY_MEAL = /\b(wedding|reception|gala)\b/i;
const RE_NOT_MEAL = /\b(meeting|call|zoom|teams|webinar|seminar|lecture|grand rounds|clinic|office hours)\b/i;
const RE_DINNER = /\bdinner\b/i;
const RE_PERSON = HOUSEHOLD.map((h) => [h.key, new RegExp(`\\b(${[h.key, ...h.names].join("|")})\\b`)]);
const RE_SOCIAL = /\b(wedding|reception|gala|party|birthday|anniversary|dinner with|friends|family)\b/i;
const RE_WORK = words(WORK_WORDS);
const RE_BARE_DINNER = /\b(dinner|reservation)\b/i;
const RE_IATA = /\b([A-Z]{3})\s*[-–>]+\s*([A-Z]{3})\b/;
const RE_FLIGHT_NO = /\b(AC|DL|B6|AA|UA|WN|AS|PD)\s?\d{2,4}\b/;
const RE_TRAVEL_WORD = /\b(flight|train|amtrak|acela)\b/i;
const RE_TRAIN = /\b(train|amtrak|acela)\b/i;
const RE_BOSTON = words(HOME_CITY_WORDS); // home city
const RE_CANCEL = /cancel(l)?ed|cancellation/i;

// ---------------------------------------------------------------- dates
// Dates are "YYYY-MM-DD" strings (compare as strings); instants are epoch ms.
export const addDays = (d, n) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const window7 = (today) => Array.from({ length: 7 }, (_, i) => addDays(today, i));
function tzOffsetMin(ms, zone) {
  const s = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(new Date(ms)).find((p) => p.type === "timeZoneName").value;
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(s);
  return m ? (m[1] === "-" ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0)) : 0;
}
/** Wall-clock time in a zone to epoch ms. */
export function zonedMs(date, hour, minute = 0, zone = NY) {
  const [y, mo, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d, hour, minute);
  let ms = guess - tzOffsetMin(guess, zone) * 60000;
  ms = guess - tzOffsetMin(ms, zone) * 60000;
  return ms;
}
const nyDate = (ms) => nyToday(new Date(ms));
const nyHM = (ms) => { const p = new Intl.DateTimeFormat("en-US", { timeZone: NY, hour: "numeric", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms)); return [+p.find((x) => x.type === "hour").value, +p.find((x) => x.type === "minute").value]; };
const at = (d, h, m = 0) => zonedMs(d, h, m);
export function fmtTime(ms) { const [h, m] = nyHM(ms); return `${h % 12 || 12}:${String(m).padStart(2, "0")}${h < 12 ? "am" : "pm"}`; }
export function mealName(d) {
  const t = new Date(d + "T12:00:00Z");
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][t.getUTCDay()];
  const mo = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][t.getUTCMonth()];
  return `Dinner${DOT}${wd} ${mo} ${t.getUTCDate()}`;
}
/** Notion date start/end -> [date, instant or null for all-day]. */
function parseWhen(s, tzName) {
  if (!s) return [null, null];
  if (s.length <= 10) return [s.slice(0, 10), null];
  let ms;
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) ms = Date.parse(s);
  else { const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(s); ms = zonedMs(m[1], +m[2], +m[3], tzName || NY); }
  return [nyDate(ms), ms];
}
export function span(dateObj) {
  dateObj = dateObj || {};
  const [sd, sdt] = parseWhen(dateObj.start, dateObj.time_zone);
  let [ed, edt] = parseWhen(dateObj.end, dateObj.time_zone);
  if (ed === null) { ed = sd; edt = null; }
  return { sd, ed, sdt, edt };
}
const covers = (sd, ed, d) => sd !== null && sd <= d && d <= (ed || sd);

// ---------------------------------------------------------------- restaurants (J5)
export function rnorm(s) {
  s = String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  s = s.replace(/^the\s+/, "").replace(/[^a-z0-9 ]/g, " ");
  return s.replace(/\s+/g, " ").trim();
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordIn = (needle, hay) => new RegExp(`\\b${esc(needle)}\\b`).test(hay);
/** difflib.SequenceMatcher.ratio for short strings (Ratcliff/Obershelp). */
export function seqRatio(a, b) {
  const matches = (a, b) => {
    if (!a.length || !b.length) return 0;
    let best = 0, bi = 0, bj = 0;
    for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
      let k = 0;
      while (i + k < a.length && j + k < b.length && a[i + k] === b[j + k]) k++;
      if (k > best) { best = k; bi = i; bj = j; }
    }
    if (!best) return 0;
    return best + matches(a.slice(0, bi), b.slice(0, bj)) + matches(a.slice(bi + best), b.slice(bj + best));
  };
  const t = a.length + b.length;
  return t ? (2 * matches(a, b)) / t : 1;
}
export function matchRestaurant(name, restaurants) {
  const n = rnorm(name);
  if (!n) return null;
  const normed = restaurants.map(([id, t]) => [id, rnorm(t)]).filter(([, t]) => t);
  const exact = normed.filter(([, t]) => t === n).map(([id]) => id);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const contain = normed.filter(([, t]) => wordIn(t, n) || wordIn(n, t)).map(([id]) => id);
  if (contain.length === 1) return contain[0];
  if (contain.length > 1) return null;
  const scored = normed.map(([id, t]) => [seqRatio(n, t), id]).sort((x, y) => y[0] - x[0]);
  if (scored.length && scored[0][0] >= 0.92 && (scored.length === 1 || scored[0][0] - scored[1][0] >= 0.05)) return scored[0][1];
  return null;
}
function findRestaurantIn(texts, restaurants) {
  const hits = new Set();
  for (const text of texts) {
    const n = rnorm(text);
    if (!n) continue;
    for (const [id, t] of restaurants) { const tn = rnorm(t); if (tn.length >= 3 && wordIn(tn, n)) hits.add(id); }
  }
  return hits.size === 1 ? [...hits][0] : null;
}

// ---------------------------------------------------------------- J1 J2 J3
const eventText = (ev) => [ev.name, ev.location, ev.notes].filter(Boolean).join(" ");
const isTripLoop = (ev) => (ev.notes || "").includes(TRIP_MARK);
function eveningOverlap(ev, d) {
  if (ev.all_day || ev.start_dt === null) return false;
  const s = ev.start_dt, e = ev.end_dt ?? s, lo = at(d, 17), hi = at(d, 22);
  if (e === s) return lo <= s && s < hi;
  return s < hi && e > lo;
}
export function isMealOut(ev, d, restaurants) {
  if (isTripLoop(ev) || !covers(ev.start, ev.end, d)) return [false, null];
  const text = eventText(ev);
  const rid = findRestaurantIn([ev.name, ev.location], restaurants);
  if (ev.all_day || ev.start_dt === null) return [RE_ALLDAY_MEAL.test(text), rid];
  if (!eveningOverlap(ev, d)) return [false, null];
  if (RE_NOT_MEAL.test(text) && !RE_DINNER.test(text)) return [false, null];
  if (RE_MEAL.test(text) || rid) return [true, rid];
  return [false, null];
}
export function attribute(ev) {
  const text = [ev.name, ev.notes].filter(Boolean).join(" ");
  const who = new Set();
  for (const [key, re] of RE_PERSON) if (re.test(text)) who.add(key);
  if (who.size) return who;
  if (RE_SOCIAL.test(text)) return new Set(PEOPLE);
  if (RE_WORK.test(text)) return new Set([PEOPLE[0]]);
  if (RE_BARE_DINNER.test(text)) return new Set(PEOPLE); // a bare "dinner" applies to everyone
  return new Set();
}
function travelLeg(ev) {
  const name = ev.name || "", text = eventText(ev);
  const pair = RE_IATA.exec(name) || RE_IATA.exec(text);
  if (!(pair || RE_FLIGHT_NO.test(text) || RE_TRAVEL_WORD.test(text) || text.includes("✈"))) return null;
  if (ev.start_dt === null) return null;
  return {
    origin: pair ? pair[1] : null, dest: pair ? pair[2] : null, boston: RE_BOSTON.test(text), train: RE_TRAIN.test(text),
    start_dt: ev.start_dt, end_dt: ev.end_dt !== null && ev.end_dt !== ev.start_dt ? ev.end_dt : ev.start_dt + 2 * 3600000,
  };
}
const legText = (leg) => {
  const kind = leg.train && !leg.origin ? "train" : "flight";
  return leg.origin ? `${kind} ${leg.origin}-${leg.dest} ${fmtTime(leg.start_dt)}` : `${kind} ${fmtTime(leg.start_dt)}`;
};
function dinnerLeg(ev, d, outbound) {
  if (ev.start !== d) return null;
  const leg = travelLeg(ev);
  if (!leg) return null;
  if (outbound) { const fromBos = leg.origin ? leg.origin === HOME_AIRPORT : leg.boston; if (fromBos && leg.start_dt >= at(d, 16)) return leg; }
  else { const toBos = leg.dest ? leg.dest === HOME_AIRPORT : leg.boston; if (toBos && leg.end_dt >= at(d, 19)) return leg; }
  return null;
}

// ---------------------------------------------------------------- evidence
const whoLabel = (people) => { const s = [...people]; return PEOPLE.every((p) => people.has(p)) ? (PEOPLE.length === 2 ? "Both" : "All") : s.sort()[0] || ""; };

export function dayEvidence(d, trips, events, restaurants) {
  const out = {}, notes = [];
  let restId = null;
  const push = (p, r) => { (out[p] = out[p] || []).push(r); };
  const away = new Set(), tripNames = [], legs = [];
  for (const t of trips) {
    const people = new Set(t.people);
    if (covers(t.start, t.end, d)) {
      if (people.size) { people.forEach((p) => { away.add(p); push(p, "trip " + t.name); }); tripNames.push(t.name); }
      continue;
    }
    if (!people.size || t.start === null) continue;
    let outbound;
    if (d === addDays(t.start, -1)) outbound = true;
    else if (d === addDays(t.end || t.start, 1)) outbound = false;
    else continue;
    for (const ev of events) {
      const leg = dinnerLeg(ev, d, outbound);
      if (leg) { people.forEach((p) => { away.add(p); push(p, legText(leg)); }); legs.push(legText(leg)); break; }
    }
  }
  if (away.size) { notes.push(`${whoLabel(away)} away`); notes.push(...tripNames); notes.push(...[...new Set(legs)].sort()); }
  for (const ev of events) {
    const [meal, rid] = isMealOut(ev, d, restaurants);
    if (!meal) continue;
    const who = attribute(ev);
    if (!who.size) continue;
    who.forEach((p) => push(p, "event " + (ev.name || "")));
    let piece = `${whoLabel(who)} out${DOT}${ev.name || ""}`;
    const loc = (ev.location || "").trim();
    if (loc && loc.length <= 40 && !(ev.name || "").toLowerCase().includes(loc.toLowerCase())) piece += DOT + loc;
    notes.push(piece);
    if (rid && restId === null) restId = rid;
  }
  return { out, notes, restaurant: restId };
}

export function homeWrite(current, outPeople, locked = false) {
  if (locked) return null;
  if (!current.length) { const home = PEOPLE.filter((p) => !outPeople.has(p)); return home.length ? home : null; }
  const neu = current.filter((p) => !outPeople.has(p));
  return neu.length < current.length ? neu : null;
}
export function rowPatch(row, outPeople, noteText, restId) {
  if (row.archived) return {}; // archived by hand
  const vals = {};
  const home = homeWrite(row.home, outPeople, row.home_locked);
  if (home !== null) vals.Home = home;
  if (noteText && !(row.notes || "").trim()) vals.Notes = noteText;
  if (restId && !row.restaurant.length) vals.Restaurant = restId;
  return vals;
}

// ---------------------------------------------------------------- reservation emails (J4)
const SUBJECT_RESTAURANT = [
  /reservation at (.+?) is confirmed/i,
  /reservation (?:at|for) (.+?)(?: on | is |\s*$)/i,
  /reservation confirmed[:\s-]+(?:at |for )?(.+?)(?: on |\s*$)/i,
  /(?:you're|you are) (?:all set|booked|confirmed) (?:at|for) (.+?)(?: on |[.!]|\s*$)/i,
  /booking (?:at|for) (.+?)(?: on |\s*$)/i,
];
const BODY_RESTAURANT = [/reservation at (.+?) (?:on|for) /i, /\bat (.{2,60}?) on (?:mon|tue|wed|thu|fri|sat|sun)/i];
const RE_DATE_LONG = /(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day,?\s+)?((?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2})(?:,?\s+(\d{4}))?/i;
const RE_TIME = /\b(\d{1,2}:\d{2})\s*([ap])\.?m\b/i;
const RE_PARTY = [/\b(\d{1,2})\s+(?:people|guests|persons?|ppl|diners)\b/i, /\b(?:party|table) (?:of|for) (\d{1,2})\b/i];
const RE_CONF = /confirmation(?: number| no\.?| code| #)?\s*[:#]?\s*#?\s*([A-Z0-9-]{4,})/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const strip = (s) => s.trim().replace(/^[ .!\-:]+|[ .!\-:]+$/g, "");
function platformOf(sender) {
  const s = (sender || "").toLowerCase();
  for (const [k, label] of [["opentable", "OpenTable"], ["resy", "Resy"], ["tock", "Tock"], ["sevenrooms", "SevenRooms"]]) if (s.includes(k)) return label;
  return null;
}
function inferDate(md, year, today) {
  const mon = MONTHS.indexOf(md.slice(0, 3).toLowerCase()), day = +md.split(/\s+/).pop();
  if (mon < 0 || !day) return null;
  const mk = (y) => { const t = new Date(Date.UTC(y, mon, day)); return t.getUTCMonth() === mon ? t.toISOString().slice(0, 10) : null; };
  if (year) return mk(+year);
  const ty = +today.slice(0, 4), tms = Date.parse(today);
  let best = null;
  for (const y of [ty - 1, ty, ty + 1]) { const c = mk(y); if (c && (best === null || Math.abs(Date.parse(c) - tms) < Math.abs(Date.parse(best) - tms))) best = c; }
  return best;
}
export function parseReservation(subject, sender, body, today) {
  subject = subject || ""; body = body || "";
  const cancel = RE_CANCEL.test(subject + " " + body.slice(0, 500));
  const text = subject + " " + body;
  let restaurant = null;
  for (const re of SUBJECT_RESTAURANT) { const m = re.exec(subject); if (m) { restaurant = strip(m[1]); break; } }
  if (!restaurant) for (const re of BODY_RESTAURANT) { const m = re.exec(body); if (m) { restaurant = strip(m[1]); break; } }
  const dm = RE_DATE_LONG.exec(text);
  const date = dm ? inferDate(dm[1].replace(".", ""), dm[2], today) : null;
  const tm = RE_TIME.exec(text);
  const time = tm ? `${tm[1].replace(/^0/, "") || "0"}${tm[2].toLowerCase()}m` : null;
  let party = null;
  for (const re of RE_PARTY) { const m = re.exec(text); if (m) { party = m[1]; break; } }
  const cm = RE_CONF.exec(text);
  let conf = cm ? cm[1] : null;
  if (conf && !/\d/.test(conf)) conf = null;
  const res = { restaurant, date, time, party, conf, platform: platformOf(sender), cancel };
  if (cancel) return conf || (restaurant && date) ? res : null;
  return restaurant && date && time ? res : null;
}
export function resolveReservations(parsed, w) {
  const cancels = parsed.filter((p) => p.cancel), keep = new Map();
  for (const p of parsed.filter((p) => !p.cancel).sort((a, b) => (a.sent || "").localeCompare(b.sent || ""))) {
    const dropped = cancels.some((c) => (c.sent || "") >= (p.sent || "") && ((p.conf && c.conf === p.conf) || (c.restaurant && c.date === p.date && rnorm(c.restaurant) === rnorm(p.restaurant))));
    if (dropped || !w.includes(p.date)) continue;
    keep.set(`${p.date}|${rnorm(p.restaurant)}`, p);
  }
  return [...keep.values()];
}
function reservationNote(r) {
  let s = r.restaurant;
  if (r.time) s += " " + r.time;
  if (r.party) s += `, table for ${r.party}`;
  if (r.conf) s += ` (${r.platform || "Reservation"} #${r.conf})`;
  else if (r.platform) s += ` (${r.platform})`;
  return s;
}

// ---------------------------------------------------------------- notion reads
const pv = (p, k) => fromProp(p.properties[k]);
function reduceEvent(p) {
  const s = span((p.properties.Date || {}).date);
  return { name: pv(p, "Name") || "", location: pv(p, "Location") || "", notes: pv(p, "Notes") || "", status: pv(p, "Status"),
    all_day: !!pv(p, "All Day") || s.sdt === null, start: s.sd, end: s.ed, start_dt: s.sdt, end_dt: s.edt };
}
function reduceTrip(p) {
  const s = span((p.properties.Date || {}).date);
  return { name: pv(p, "Name") || "", people: pv(p, "People") || [], start: s.sd, end: s.ed };
}
function reduceMeal(p) {
  const s = span((p.properties.Date || {}).date);
  return { id: p.id, date: s.sd, created: p.created_time || "", home: pv(p, "Home") || [],
    home_locked: "Home locked" in p.properties ? !!pv(p, "Home locked") : false,
    notes: pv(p, "Notes") || "", restaurant: pv(p, "Restaurant") || [], archived: !!pv(p, "Archived") };
}

// ---------------------------------------------------------------- job
/** Hook for reservation emails. Returns {parsed, ok}. Replaced once mail access exists. */
export let fetchReservations = async () => ({ parsed: [], ok: false, why: "mail not connected on Cloudflare yet" });

export async function run({ env, nc, log }) {
  const today = nyToday(), w = window7(today);
  let mdb;
  try {
    mdb = await nc.retrieveDatabase(MEAL_DB);
    await nc.retrieveDatabase(CAL_DB);
    await nc.retrieveDatabase(TRAVEL_DB);
  } catch (e) { log(`${TAG} FAILED: Notion API ${String(e.message).slice(0, 200)}`); return 1; }
  const props = mdb.properties || {};
  const homeOpts = new Set(((props.Home || {}).multi_select || {}).options?.map((o) => o.name) || []);
  const mealOpts = new Set(((props.Meal || {}).select || {}).options?.map((o) => o.name) || []);
  if (!PEOPLE.every((p) => homeOpts.has(p)) || !mealOpts.has("Dinner")) { log(`${TAG} FAILED: Meal Plan Home or Meal options changed`); return 1; }
  const rel = (props.Restaurant || {}).relation || {};
  let restaurants = [];
  try {
    if (!rel.database_id) throw new Error("Restaurant relation has no database id");
    restaurants = (await nc.queryDatabase(rel.database_id)).map((p) => [p.id, titleOf(p)]);
  } catch (e) { log(`restaurants unreadable, names go to Notes: ${String(e.message).slice(0, 200)}`); }

  const errors = [];
  // 1. archive the past
  let archived = 0, past;
  try {
    past = await nc.queryDatabase(MEAL_DB, { and: [{ property: "Date", date: { before: today } }, { property: "Archived", checkbox: { equals: false } }] });
  } catch (e) { log(`${TAG} FAILED: Notion query failed: ${String(e.message).slice(0, 200)}`); return 1; }
  for (const p of past) {
    try { await nc.updatePage(p.id, { Archived: toProp("checkbox", true) }); archived++; }
    catch (e) { errors.push(`archive ${p.id}: ${String(e.message).slice(0, 120)}`); }
  }

  // 2. evidence
  let cal, tripsRaw, meals;
  try {
    cal = await nc.queryDatabase(CAL_DB, { and: [{ property: "Date", date: { on_or_before: addDays(today, 7) } }, { property: "Date", date: { on_or_after: addDays(today, -30) } }] });
    tripsRaw = await nc.queryDatabase(TRAVEL_DB, { property: "Status", select: { equals: "Booked" } });
    meals = await nc.queryDatabase(MEAL_DB, { and: [{ property: "Meal", select: { equals: "Dinner" } }, { property: "Date", date: { on_or_after: w[0] } }, { property: "Date", date: { on_or_before: w[6] } }] });
  } catch (e) { log(`${TAG} FAILED: Notion query failed: ${String(e.message).slice(0, 200)}`); return 1; }
  const events = cal.map(reduceEvent).filter((e) => e.status !== "Removed from Calendar" && e.start !== null && e.start <= w[6] && (e.end || e.start) >= w[0]);
  const trips = [];
  for (const p of tripsRaw) {
    const t = reduceTrip(p);
    if (t.start === null || t.start > addDays(w[6], 1) || (t.end || t.start) < addDays(w[0], -1)) continue;
    if (!t.people.length && w.some((d) => covers(t.start, t.end, d))) log(`trip ${t.name} has no People`);
    trips.push(t);
  }

  // 3. reservation emails
  let parsed = [];
  try {
    const r = await fetchReservations({ env, today, log });
    parsed = r.parsed;
    if (!r.ok) log(`meal-plan gmail lookup skipped (${r.why || "failed"}), continuing without it`);
  } catch (e) { log(`meal-plan gmail lookup failed (${e.name}), continuing without it`); }
  const reservations = resolveReservations(parsed, w);

  const rowsByDate = new Map();
  for (const r of meals.map(reduceMeal).sort((a, b) => a.created.localeCompare(b.created))) {
    if (rowsByDate.has(r.date)) { log(`duplicate dinner rows on ${r.date}`); continue; }
    rowsByDate.set(r.date, r);
  }

  let created = 0, updated = 0;
  for (const d of w) {
    const ev = dayEvidence(d, trips, events, restaurants);
    const notes = [...ev.notes];
    let restId = ev.restaurant;
    for (const r of reservations.filter((x) => x.date === d)) {
      if (rnorm(r.restaurant) && rnorm(notes.join(" ")).includes(rnorm(r.restaurant))) {
        if (restId === null) restId = matchRestaurant(r.restaurant, restaurants);
        continue;
      }
      notes.push(reservationNote(r));
      if (restId === null) restId = matchRestaurant(r.restaurant, restaurants);
    }
    const noteText = notes.filter(Boolean).join(DOT);
    const outPeople = new Set(Object.keys(ev.out));
    const row = rowsByDate.get(d);
    if (!row) {
      const vals = { Name: toProp("title", mealName(d)), Date: toProp("date", d), Meal: toProp("select", "Dinner") };
      const home = homeWrite([], outPeople);
      if (home) vals.Home = toProp("multi_select", home);
      if (noteText) vals.Notes = toProp("rich_text", noteText);
      if (restId) vals.Restaurant = toProp("relation", [restId]);
      try { await nc.createPage(MEAL_DB, vals); created++; log(`create ${mealName(d)}${home ? " home " + home.join("+") : ""}${noteText ? DOT + noteText : ""}`); }
      catch (e) { errors.push(`create ${d}: ${String(e.message).slice(0, 200)}`); }
      continue;
    }
    const patch = rowPatch(row, outPeople, noteText, restId);
    if ("Home" in patch) for (const p of row.home) if (!patch.Home.includes(p)) log(`untick ${p} ${d}: ${(ev.out[p] || []).join("; ")}`);
    const kinds = { Home: "multi_select", Notes: "rich_text", Restaurant: "relation" };
    const vals = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, toProp(kinds[k], k === "Restaurant" ? [v] : v)]));
    if (!Object.keys(vals).length) continue;
    try { await nc.updatePage(row.id, vals); updated++; log(`update ${d}: ${Object.keys(vals).join(", ")}`); }
    catch (e) { errors.push(`update ${d}: ${String(e.message).slice(0, 200)}`); }
  }
  let line = `${TAG}: ${archived} rows archived, ${created} rows created, ${updated} rows updated, window ${w[0]}..${w[6]}`;
  if (errors.length) line += ` (WRITE ERRORS: ${errors.length})`;
  log(line);
  errors.forEach((e) => log(e));
  return 0;
}
