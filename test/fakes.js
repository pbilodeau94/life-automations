// In-memory stand-ins for Notion, Todoist, Strava, Hevy, GitHub and a feed, so every recipe
// can be tested without a network or any account. Only what the recipes use is implemented.
import { fromProp } from "../src/core/lib.js";

export class MemKV {
  constructor() { this.m = new Map(); }
  async get(k, t) { const v = this.m.get(k); return v === undefined ? null : t === "json" ? JSON.parse(v) : v; }
  async put(k, v) { this.m.set(k, String(v)); }
  async delete(k) { this.m.delete(k); }
}

let n = 0;
const id = () => `${(++n).toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
const now = () => new Date(Date.now() + n * 60000).toISOString();

function textProp(type, s) { return { type, [type]: s ? [{ plain_text: s, text: { content: s } }] : [] }; }
/** A stored page property from what a recipe wrote ({select:{name}} etc.). */
function stored(type, w) {
  const v = w[type];
  if (type === "title" || type === "rich_text") return textProp(type, (v || []).map((r) => r.text.content).join(""));
  return { type, [type]: v };
}

function test(f, page) {
  if (!f) return true;
  if (f.and) return f.and.every((x) => test(x, page));
  if (f.or) return f.or.some((x) => test(x, page));
  if (f.timestamp) return page.created_time.slice(0, 10) >= f.created_time.on_or_after;
  const p = page.properties[f.property];
  const v = p ? fromProp(p) : null;
  const [kind] = Object.keys(f).filter((k) => k !== "property");
  const c = f[kind], d = v ? String(v).slice(0, 10) : null;
  if ("is_empty" in c) return v === null || v === "" || (Array.isArray(v) && !v.length);
  if (kind === "date") {
    if (!d) return false;
    if (c.on_or_after) return d >= c.on_or_after.slice(0, 10);
    if (c.on_or_before) return d <= c.on_or_before.slice(0, 10);
    if (c.before) return d < c.before.slice(0, 10);
    if (c.equals) return d === c.equals.slice(0, 10);
  }
  if ("equals" in c) return v === c.equals;
  return true;
}

export class World {
  constructor() {
    this.dbs = {}; this.blocks = {}; this.tasks = {}; this.projects = [{ id: "proj1", name: "Plan" }];
    this.feed = ""; this.csv = ""; this.gist = null; this.strava = []; this.hevy = { workouts: [], routines: {} }; this.calls = [];
  }
  db(props, rows = []) {
    const dbId = id();
    this.dbs[dbId] = { schema: props, pages: [] };
    for (const r of rows) this.addRow(dbId, r);
    return dbId;
  }
  addRow(dbId, values, extra = {}) {
    const schema = this.dbs[dbId].schema, properties = {};
    for (const [name, type] of Object.entries(schema)) {
      const v = values[name];
      if (type === "title" || type === "rich_text") properties[name] = textProp(type, v || "");
      else if (type === "select" || type === "status") properties[name] = { type, [type]: v ? { name: v } : null };
      else if (type === "multi_select") properties[name] = { type, multi_select: (v || []).map((x) => ({ name: x })) };
      else if (type === "date") properties[name] = { type, date: v ? { start: v } : null };
      else properties[name] = { type, [type]: v ?? null };
    }
    const page = { object: "page", id: id(), created_time: extra.created || now(), last_edited_time: now(), properties };
    this.dbs[dbId].pages.push(page);
    this.blocks[page.id] = [];
    return page;
  }
  rows(dbId) { return this.dbs[dbId].pages.map((p) => Object.fromEntries(Object.entries(p.properties).map(([k, v]) => [k, fromProp(v)]))); }
  page(pid) { for (const d of Object.values(this.dbs)) { const p = d.pages.find((x) => x.id === pid); if (p) return [p, d]; } return [null, null]; }

  async fetch(input, init = {}) {
    const url = new URL(typeof input === "string" ? input : input.url), method = init.method || "GET";
    const body = init.body && typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : null;
    this.calls.push(`${method} ${url.host}${url.pathname}`);
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    const p = url.pathname;
    if (url.host === "api.notion.com") {
      let m;
      if ((m = /^\/v1\/databases\/([^/]+)$/.exec(p))) { const d = this.dbs[m[1]]; if (!d) return json({ code: "object_not_found" }, 404); return json({ object: "database", properties: Object.fromEntries(Object.entries(d.schema).map(([k, t]) => [k, { type: t, [t]: {} }])) }); }
      if ((m = /^\/v1\/databases\/([^/]+)\/query$/.exec(p))) return json({ results: this.dbs[m[1]].pages.filter((x) => !x.archived && test(body.filter, x)), has_more: false });
      if (p === "/v1/pages" && method === "POST") {
        const d = this.dbs[body.parent.database_id];
        const page = this.addRow(body.parent.database_id, {});
        for (const [k, w] of Object.entries(body.properties)) page.properties[k] = stored(d.schema[k], w);
        this.blocks[page.id] = (body.children || []).map((b) => ({ ...b, id: id(), [b.type]: { rich_text: b[b.type].rich_text.map((r) => ({ ...r, plain_text: r.text.content })) } }));
        page.cover = body.cover;
        return json(page);
      }
      if ((m = /^\/v1\/pages\/([^/]+)$/.exec(p)) && method === "PATCH") {
        const [page, d] = this.page(m[1]);
        for (const [k, w] of Object.entries(body.properties || {})) page.properties[k] = stored(d.schema[k], w);
        page.last_edited_time = now();
        return json(page);
      }
      if ((m = /^\/v1\/blocks\/([^/]+)\/children$/.exec(p))) {
        const list = (this.blocks[m[1]] ||= []);
        if (method === "PATCH") { const added = body.children.map((b) => ({ ...b, id: id(), [b.type]: { rich_text: b[b.type].rich_text.map((r) => ({ ...r, plain_text: r.text.content })) } })); list.push(...added); return json({ results: added }); }
        return json({ results: list, has_more: false });
      }
      if ((m = /^\/v1\/blocks\/([^/]+)$/.exec(p))) {
        for (const list of Object.values(this.blocks)) {
          const i = list.findIndex((b) => b.id === m[1]);
          if (i < 0) continue;
          if (method === "DELETE") list.splice(i, 1);
          else list[i] = { ...list[i], ...body, [list[i].type]: { rich_text: body[list[i].type].rich_text.map((r) => ({ ...r, plain_text: r.text.content })) } };
          return json({ id: m[1] });
        }
        return json({}, 404);
      }
    }
    if (url.host === "api.todoist.com") {
      let m;
      if (p === "/api/v1/projects" && method === "GET") return json({ results: this.projects });
      if (p === "/api/v1/projects" && method === "POST") { const pr = { id: "proj" + (this.projects.length + 1), name: body.name }; this.projects.push(pr); return json(pr); }
      if (p === "/api/v1/tasks" && method === "GET") return json({ results: Object.values(this.tasks).filter((t) => !t.checked && !t.is_deleted && t.project_id === url.searchParams.get("project_id")) });
      if (p === "/api/v1/tasks" && method === "POST") { const t = { id: String(Object.keys(this.tasks).length + 100), ...body, due: { date: body.due_string.slice(0, 10), ...(body.due_string.length > 10 ? { datetime: body.due_string.replace(" ", "T") + ":00" } : {}) }, checked: false }; this.tasks[t.id] = t; return json(t); }
      if ((m = /^\/api\/v1\/tasks\/(\d+)$/.exec(p))) {
        const t = this.tasks[m[1]];
        if (!t || t.is_deleted) return json({}, 404);
        if (method === "GET") return json(t);
        if (method === "DELETE") { t.is_deleted = true; return new Response(null, { status: 204 }); }
        Object.assign(t, body); if (body.due_string) t.due = { date: body.due_string.slice(0, 10), ...(body.due_string.length > 10 ? { datetime: body.due_string.replace(" ", "T") + ":00" } : {}) };
        return json(t);
      }
      if ((m = /^\/api\/v1\/tasks\/(\d+)\/close$/.exec(p))) { this.tasks[m[1]].checked = true; return new Response(null, { status: 204 }); }
    }
    if (url.host === "feed.example") return new Response(this.feed, { status: 200 });
    if (url.host === "csv.example") return new Response(this.csv, { status: 200 });
    if (url.host === "api.github.com") { this.gist = JSON.parse(body.files["data.json"].content); return json({ files: {} }); }
    if (url.host === "www.strava.com") {
      if (p === "/oauth/token") return json({ access_token: "a", refresh_token: "r", expires_at: Date.now() / 1000 + 3600 });
      if (p === "/api/v3/athlete/activities") return json(this.strava);
      const m = /activities\/(\d+)$/.exec(p); if (m) return json(this.strava.find((a) => String(a.id) === m[1]));
    }
    if (url.host === "api.hevyapp.com") {
      if (p === "/v1/workouts") return json({ workouts: this.hevy.workouts });
      const m = /^\/v1\/routines\/(.+)$/.exec(p);
      if (m && method === "GET") return json({ routine: this.hevy.routines[m[1]] });
      if (m && method === "PUT") { const r = this.hevy.routines[m[1]]; this.hevy.routines[m[1]] = { ...r, ...body.routine, id: m[1] }; return json({ routine: this.hevy.routines[m[1]] }); }
    }
    return new Response("not faked: " + url, { status: 599 });
  }
}
