// Shared helpers for the home-sync worker: Notion and Todoist clients, logging and
// local-time helpers. Tokens come from worker secrets and are never logged.
// The "ny" helpers use the time zone set in config.js (TZ), not only New York.
import { TZ } from "./config.js";
export { TZ };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- logging

export class Log {
  constructor(job) {
    this.job = job;
    this.lines = [];
  }
  log(msg) {
    for (const line of String(msg).replace(/\n+$/, "").split("\n")) {
      this.lines.push(`[${nyStamp()}] ${line}`);
    }
  }
}

// ---------------------------------------------------------------- time

function parts(date = new Date()) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short", hourCycle: "h23",
  });
  const o = {};
  for (const p of f.formatToParts(date)) o[p.type] = p.value;
  return o;
}
export function nyStamp(date = new Date()) {
  const p = parts(date);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
/** Today's local date as YYYY-MM-DD. */
export function nyToday(date = new Date()) {
  const p = parts(date);
  return `${p.year}-${p.month}-${p.day}`;
}
/** {date, hour, minute, weekday 0=Sun} in local time. */
export function nyNow(date = new Date()) {
  const p = parts(date);
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minute: +p.minute, weekday: wd };
}
/** Add days to a YYYY-MM-DD date. */
export function addDays(iso, n) {
  const d = new Date(iso.slice(0, 10) + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Weekday (0=Sun) of a YYYY-MM-DD date. */
export function weekday(iso) {
  return new Date(iso.slice(0, 10) + "T12:00:00Z").getUTCDay();
}
/** UTC offset string (like -05:00) of the configured time zone on a date. */
export function nyOffset(iso) {
  const d = new Date(iso.slice(0, 10) + "T12:00:00Z");
  const s = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset" })
    .formatToParts(d).find((p) => p.type === "timeZoneName").value; // GMT-05:00
  return s.replace("GMT", "") || "+00:00";
}
/** Local date of an ISO timestamp (dates pass through). */
export function localDate(value) {
  if (!value) return null;
  if (value.length <= 10) return value;
  return nyToday(new Date(value));
}

// ---------------------------------------------------------------- HTTP

function retryAfter(v) {
  if (!v) return null;
  const n = Number(v);
  if (!Number.isNaN(n)) return Math.max(0, n * 1000);
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : Math.max(0, t - Date.now());
}

async function call(url, init, where, log, maxAttempts = 5) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let resp;
    try {
      resp = await fetch(url, init);
    } catch (e) {
      if (attempt === maxAttempts) throw new Error(`${where} failed: network error: ${e.message}`);
      const d = Math.min(30000, 1000 * 2 ** (attempt - 1));
      log && log(`${where} network error (${e.message}), retry ${attempt}/${maxAttempts - 1} in ${d / 1000}s`);
      await sleep(d);
      continue;
    }
    if (resp.ok) {
      const text = await resp.text();
      return text ? JSON.parse(text) : {};
    }
    const status = resp.status;
    const body = await resp.text();
    let err = {};
    try { err = JSON.parse(body || "{}"); } catch { /* not json */ }
    const retryable = status === 429 || status >= 500;
    if (!retryable || attempt === maxAttempts) {
      const e = new Error(`${where} failed: HTTP ${status} ${err.code || ""}: ${(err.message || body || "").slice(0, 300)}`);
      e.status = status;
      e.code = err.code;
      throw e;
    }
    const d = retryAfter(resp.headers.get("Retry-After")) ?? Math.min(30000, 1000 * 2 ** (attempt - 1));
    log && log(`${where} got HTTP ${status}, retry ${attempt}/${maxAttempts - 1} in ${(d / 1000).toFixed(1)}s`);
    await sleep(d);
  }
  throw new Error(`${where} failed after ${maxAttempts} attempts`);
}

// ---------------------------------------------------------------- Notion

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const TEXT_CHUNK = 2000;

export class Notion {
  constructor(token, { dryRun = false, log } = {}) {
    if (!token) throw new Error("NOTION_TOKEN secret is not set");
    this.token = token;
    this.dryRun = dryRun;
    this.log = log || (() => {});
    this.last = 0;
    this.requestCount = 0;
    this.writes = 0;
  }
  async request(method, path, payload, query) {
    let url = NOTION_API + path;
    if (query) {
      const q = Object.entries(query).filter(([, v]) => v !== undefined && v !== null);
      if (q.length) url += "?" + new URLSearchParams(q).toString();
    }
    const wait = this.last + 340 - Date.now();
    if (wait > 0) await sleep(wait);
    this.last = Date.now();
    this.requestCount++;
    try {
      return await call(url, {
        method,
        headers: {
          Authorization: "Bearer " + this.token,
          "Notion-Version": NOTION_VERSION,
          "Content-Type": "application/json",
        },
        body: payload !== undefined && payload !== null ? JSON.stringify(payload) : undefined,
      }, `notion ${method} ${path}`, this.log);
    } catch (e) {
      if (e.status === 404 || e.code === "object_not_found" || e.code === "restricted_resource") {
        const ids = path.split("?")[0].split("/").filter((s) => s.replace(/-/g, "").length === 32);
        throw new Error(`Notion cannot see ${ids.join(", ") || "(unknown id)"}. Share it with the home-sync integration (page menu > Connections), or check the id.`);
      }
      throw e;
    }
  }
  async paginate(method, path, payload, query) {
    const out = [];
    let cursor;
    for (;;) {
      let res;
      if (method === "GET") {
        res = await this.request("GET", path, null, { ...(query || {}), page_size: 100, start_cursor: cursor });
      } else {
        const body = { ...(payload || {}), page_size: 100 };
        if (cursor) body.start_cursor = cursor;
        res = await this.request(method, path, body);
      }
      out.push(...(res.results || []));
      if (!res.has_more || !res.next_cursor) return out;
      cursor = res.next_cursor;
    }
  }
  async write(what, method, path, payload, stub = {}) {
    if (this.dryRun) {
      let detail = "";
      if (payload && typeof payload === "object") {
        if (payload.properties) detail = " properties=" + Object.keys(payload.properties).sort().join(",");
        if (payload.children) detail += ` children=${payload.children.length}`;
        if ("archived" in payload) detail += ` archived=${payload.archived}`;
        if (payload.after) detail += ` after=${payload.after}`;
        if (payload.icon) detail += " icon=yes";
      }
      this.log(`DRY RUN: would ${what} ${path}${detail}`);
      return { ...stub, dry_run: true };
    }
    this.writes++;
    return this.request(method, path, payload);
  }
  // reads
  queryDatabase(dbId, filter, sorts) {
    const body = {};
    if (filter) body.filter = filter;
    if (sorts) body.sorts = sorts;
    return this.paginate("POST", `/databases/${dbId}/query`, body);
  }
  retrieveDatabase(dbId) { return this.request("GET", `/databases/${dbId}`); }
  getPage(id) { return this.request("GET", `/pages/${id}`); }
  getBlockChildren(id) { return this.paginate("GET", `/blocks/${id}/children`); }
  // writes
  createPage(parentDb, properties, { children, icon, cover } = {}) {
    const body = { parent: { database_id: parentDb }, properties };
    if (children && children.length) body.children = children;
    if (icon) body.icon = typeof icon === "object" ? icon : { type: "external", external: { url: icon } };
    if (cover) body.cover = typeof cover === "object" ? cover : { type: "external", external: { url: cover } };
    return this.write("create page in database", "POST", "/pages", body, { object: "page", id: null, properties });
  }
  updatePage(id, properties, archived) {
    const body = {};
    if (properties) body.properties = properties;
    if (archived !== undefined) body.archived = archived;
    return this.write("update page", "PATCH", `/pages/${id}`, body, { object: "page", id });
  }
  updateBlock(id, block) { return this.write("update block", "PATCH", `/blocks/${id}`, block, { object: "block", id }); }
  async appendBlockChildren(id, children, after) {
    const results = [];
    for (let i = 0; i < children.length; i += 100) {
      const body = { children: children.slice(i, i + 100) };
      if (after) body.after = after;
      const res = await this.write("append blocks to", "PATCH", `/blocks/${id}/children`, body, { results: [] });
      results.push(...(res.results || []));
      if (after && res.results && res.results.length) after = res.results[res.results.length - 1].id || after;
    }
    return { object: "list", results };
  }
  deleteBlock(id) { return this.write("delete block", "DELETE", `/blocks/${id}`, null, { object: "block", id, archived: true }); }
}

export function plain(rich) {
  return (rich || []).map((r) => r.plain_text ?? (r.text || {}).content ?? "").join("");
}
export function rich(text) {
  text = text === null || text === undefined ? "" : String(text);
  const out = [];
  for (let i = 0; i < text.length; i += TEXT_CHUNK) out.push({ type: "text", text: { content: text.slice(i, i + TEXT_CHUNK) } });
  return out;
}
/** Plain JS value of a page property object. */
export function fromProp(prop) {
  if (!prop) return null;
  const kind = prop.type;
  const val = prop[kind];
  if (kind === "title" || kind === "rich_text") return plain(val);
  if (["number", "checkbox", "url", "email", "phone_number"].includes(kind)) return val;
  if (kind === "select" || kind === "status") return val ? val.name : null;
  if (kind === "multi_select") return (val || []).map((o) => o.name);
  if (kind === "date") return val ? val.start : null;
  if (kind === "relation") return (val || []).map((r) => r.id);
  return val;
}
export function dateRange(prop) {
  const v = (prop || {}).date || {};
  return [v.start || null, v.end || null];
}
export function pageValue(page, name) {
  if (!(name in page.properties)) throw new Error(`property ${name} missing`);
  return fromProp(page.properties[name]);
}
export function toProp(kind, value) {
  if (kind === "title" || kind === "rich_text") return { [kind]: rich(value) };
  if (kind === "number") return { number: value };
  if (kind === "checkbox") return { checkbox: !!value };
  if (kind === "url") return { url: value || null };
  if (kind === "select" || kind === "status") return { [kind]: value ? { name: value } : null };
  if (kind === "multi_select") return { multi_select: (value || []).map((v) => ({ name: v })) };
  if (kind === "date") {
    if (!value) return { date: null };
    if (Array.isArray(value)) return { date: { start: value[0], end: value[1] } };
    return { date: { start: value } };
  }
  if (kind === "relation") return { relation: (value || []).map((v) => ({ id: v })) };
  throw new Error("unsupported property type for writing: " + kind);
}
export function titleOf(obj) {
  if (obj.object === "database") return plain(obj.title);
  for (const p of Object.values(obj.properties || {})) if (p.type === "title") return plain(p.title);
  return "";
}
export const compact = (id) => String(id || "").replace(/-/g, "");

// ---------------------------------------------------------------- Todoist

const TODOIST_API = "https://api.todoist.com/api/v1";

export class Todoist {
  constructor(token, { dryRun = false, log } = {}) {
    if (!token) throw new Error("TODOIST_TOKEN secret is not set");
    this.token = token;
    this.dryRun = dryRun;
    this.log = log || (() => {});
    this.fake = 0;
  }
  async request(method, path, payload, query) {
    let url = TODOIST_API + path;
    if (query) {
      const q = Object.entries(query).filter(([, v]) => v !== undefined && v !== null);
      if (q.length) url += "?" + new URLSearchParams(q).toString();
    }
    const headers = { Authorization: "Bearer " + this.token };
    if (payload) headers["Content-Type"] = "application/json";
    return call(url, { method, headers, body: payload ? JSON.stringify(payload) : undefined }, `todoist ${method} ${path}`, this.log);
  }
  async paginate(path, query, key = "results") {
    const out = [];
    let cursor;
    for (;;) {
      const res = (await this.request("GET", path, null, { ...(query || {}), limit: 200, cursor })) || {};
      out.push(...(res[key] || []));
      cursor = res.next_cursor;
      if (!cursor) return out;
    }
  }
  async write(what, method, path, payload, stub = {}) {
    if (this.dryRun) {
      this.log(`DRY RUN: would ${what}`);
      this.fake++;
      return { ...stub, id: `dry-${this.fake}`, dry_run: true };
    }
    return this.request(method, path, payload);
  }
  projects() { return this.paginate("/projects"); }
  sections(projectId) { return this.paginate("/sections", { project_id: projectId }); }
  tasks(projectId, sectionId) { return this.paginate("/tasks", { project_id: projectId, section_id: sectionId }); }
  async getTask(id) {
    try { return await this.request("GET", `/tasks/${id}`); } catch (e) { if (e.status === 404) return null; throw e; }
  }
  addProject(name) { return this.write(`create project "${name}"`, "POST", "/projects", { name }, { name }); }
  addSection(name, projectId) { return this.write(`create section "${name}"`, "POST", "/sections", { name, project_id: projectId }, { name, project_id: projectId }); }
  async ensureProject(name) {
    const hits = (await this.projects()).filter((p) => p.name === name && !p.is_archived);
    if (hits.length > 1) throw new Error(`${hits.length} Todoist projects are named "${name}"`);
    return hits[0] || this.addProject(name);
  }
  async ensureSection(name, projectId) {
    if (String(projectId).startsWith("dry-")) return this.addSection(name, projectId);
    const hits = (await this.sections(projectId)).filter((s) => s.name === name);
    if (hits.length > 1) throw new Error(`${hits.length} sections named "${name}"`);
    return hits[0] || this.addSection(name, projectId);
  }
  addTask(content, fields = {}) {
    const body = { ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null)), content };
    return this.write(`create task "${content}"`, "POST", "/tasks", body, body);
  }
  updateTask(id, fields) { return this.write(`update task ${id} (${Object.keys(fields).sort().join(",")})`, "POST", `/tasks/${id}`, fields, { ...fields }); }
  moveTask(id, sectionId) { return this.write(`move task ${id}`, "POST", `/tasks/${id}/move`, { section_id: sectionId }); }
  closeTask(id) { return this.write(`close task ${id}`, "POST", `/tasks/${id}/close`); }
  reopenTask(id) { return this.write(`reopen task ${id}`, "POST", `/tasks/${id}/reopen`); }
  deleteTask(id) { return this.write(`delete task ${id}`, "DELETE", `/tasks/${id}`); }
}

// ---------------------------------------------------------------- misc

/** Strip accents, lowercase, collapse spaces. */
export function fold(s) {
  return String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------- CSV + CellarTracker

/** RFC 4180 CSV into an array of row objects keyed by the header. */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = "", q = false;
  const s = String(text || "").replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); if (row.length > 1 || row[0] !== "") rows.push(row); }
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

const CP1252 = { 0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x2c6, 0x89: 0x2030, 0x8a: 0x160, 0x8b: 0x2039, 0x8c: 0x152, 0x8e: 0x17d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0x2dc, 0x99: 0x2122, 0x9a: 0x161, 0x9b: 0x203a, 0x9c: 0x153, 0x9e: 0x17e, 0x9f: 0x178 };
export function decodeCp1252(bytes) {
  let out = "";
  for (const b of bytes) out += String.fromCharCode(b >= 0x80 && b <= 0x9f ? (CP1252[b] || b) : b);
  return out;
}

export const CT_TABLES = [
  ["List", { Table: "List", Location: "1" }],
  ["Tag", { Table: "Tag" }],
  ["Consumed", { Table: "Consumed" }],
  ["Notes", { Table: "Notes" }],
  ["Purchase", { Table: "Purchase" }],
  ["Availability", { Table: "Availability" }],
  ["Bottles", { Table: "Bottles" }],
];

/** Download one CellarTracker table. Errors never carry the URL or the login. */
export async function fetchCtTable(env, params) {
  const table = params.Table;
  if (!env.CT_USERNAME || !env.CT_PASSWORD) throw new Error(`${table}: no CellarTracker login (CT_USERNAME/CT_PASSWORD secrets)`);
  const q = new URLSearchParams({ User: env.CT_USERNAME, Password: env.CT_PASSWORD, Format: "csv", ...params });
  let r;
  try {
    r = await fetch("https://www.cellartracker.com/xlquery.asp?" + q.toString(), { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0 (home-sync)" } });
  } catch (e) { throw new Error(`${table}: ${e.name || "network error"}`); }
  if (r.status >= 300 && r.status < 400) throw new Error(`${table}: redirected (HTTP ${r.status})`);
  if (!r.ok) throw new Error(`${table}: HTTP ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  const ctype = (r.headers.get("content-type") || "").toLowerCase();
  let text;
  if (ctype.includes("utf-8")) text = new TextDecoder("utf-8").decode(bytes);
  else text = decodeCp1252(bytes);
  text = text.replace(/^﻿/, "");
  if (text.trimStart().startsWith("<")) throw new Error(`${table}: CellarTracker returned a web page, check the saved login`);
  return text.replace(/\r\n/g, "\n");
}

/** Latest CellarTracker CSVs live in KV as ct:<Table> = {at, text}. */
export async function ctGet(env, name) {
  const v = await env.STATE.get(`ct:${name}`, "json");
  if (!v) return null;
  return { ...v, ageH: (Date.now() - Date.parse(v.at)) / 3600000 };
}
