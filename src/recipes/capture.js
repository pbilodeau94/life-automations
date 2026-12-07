// capture: a private endpoint that files what you send it into Notion. Built for a phone or
// watch Shortcut ("Hey Siri, journal"), but anything that can POST JSON works.
// Answers go to today's page in a journal database (made if missing, otherwise appended to
// the end), and an optional "inbox" field becomes its own row in an inbox database.
//
// Routes (token = CAPTURE_TOKEN secret, as ?token= or "Authorization: Bearer ..."):
//   GET  /<job>/question   today's rotating question as JSON { id, question }
//   POST /<job>            JSON body with the fields below; answers with a short line to show
//
// options:
//   database   journal database id
//   props      { title: "Name", date: "Date" }
//   filter     optional { property, value } that marks journal pages, e.g. { property: "Type", value: "Daily" }
//   sections   [{ field: "happened", heading: "What happened today" }, ...]: appended as heading + text
//   fields     [{ field: "mood", property: "Mood" }]: written to a property, only while it is empty
//   heading    heading put above appended answers on an existing page (default "Captured")
//   questions  optional list of rotating questions; the answer arrives as field "answer"
//   inbox      optional { database, props: { title: "Name", date: "Date", question: "Question", answer: "Answer" } }
//   dayStartsAt  hour; answers before it count for the day before (default 4)
//
// Answer text is never written to the logs. A retried POST with the same answers is ignored.
import { addDays, localNow, rich } from "../core/lib.js";
import { titleFor } from "./auto-title.js";
import { schemaOf, prop, val, isEmpty } from "../core/schema.js";

const SKIP = /^\s*(skip|nothing|none|no|nope|pass|n\/a)\.?\s*$/i;
const clean = (v) => { const s = String(v ?? "").replace(/\s+/g, " ").trim(); return s && !SKIP.test(s) ? s.slice(0, 6000) : ""; };
const block = (type, t) => ({ object: "block", type, [type]: { rich_text: rich(t) } });

export function captureDay(o, date = new Date()) {
  const n = localNow(date);
  return n.hour < (o.dayStartsAt ?? 4) ? addDays(n.date, -1) : n.date;
}
async function hash(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function tokenOk(request, url, env) {
  const t = url.searchParams.get("token") || (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const want = env.CAPTURE_TOKEN || "";
  if (!want || t.length !== want.length) return false;
  let x = 0; for (let i = 0; i < t.length; i++) x |= t.charCodeAt(i) ^ want.charCodeAt(i);
  return x === 0;
}
const textRes = (s, status = 200) => new Response(s, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

async function question(ctx, o) {
  const qs = o.questions || [];
  if (!qs.length) return { id: null, question: null };
  const i = (await ctx.env.STATE.get(`job:${ctx.job}:qindex`, "json")) || 0;
  return { id: i % qs.length, question: qs[i % qs.length] };
}

export async function submit(ctx, o, raw, now = new Date()) {
  const { notion, log, dryRun, env } = ctx;
  const a = Object.fromEntries(Object.entries(raw || {}).map(([k, v]) => [k, clean(v)]));
  const day = captureDay(o, now);
  const P = { title: "Name", date: "Date", ...(o.props || {}) };
  const secs = (o.sections || []).filter((s) => a[s.field]), flds = (o.fields || []).filter((f) => a[f.field]);
  if (!secs.length && !flds.length && !a.answer && !a.inbox) { log("nothing to save"); return "Nothing to save."; }
  const sig = `job:${ctx.job}:seen:${await hash(day + JSON.stringify(a))}`;
  if (!dryRun && (await env.STATE.get(sig))) { log("same answers already saved"); return "Already saved."; }
  const done = [];
  if (secs.length || flds.length) {
    const schema = await schemaOf(notion, o.database);
    const and = [{ property: P.date, date: { equals: day } }];
    if (o.filter) and.push({ property: o.filter.property, [schema[o.filter.property].type]: { equals: o.filter.value } });
    const [page] = await notion.queryDatabase(o.database, { and });
    const blocks = secs.flatMap((s) => [block("heading_3", s.heading || s.field), block("paragraph", a[s.field])]);
    if (page) {
      const props = {};
      for (const f of flds) if (isEmpty(val(page, f.property))) props[f.property] = prop(schema, f.property, a[f.field]);
      if (Object.keys(props).length) await notion.updatePage(page.id, props);
      if (blocks.length) await notion.appendBlockChildren(page.id, [block("heading_2", o.heading || "Captured"), ...blocks]);
      log(`journal: added ${secs.length} answers to ${day}; set ${Object.keys(props).join(", ") || "no properties"}`);
      done.push("added to today");
    } else {
      const props = { [P.title]: prop(schema, P.title, titleFor(day)), [P.date]: prop(schema, P.date, day) };
      if (o.filter) props[o.filter.property] = prop(schema, o.filter.property, o.filter.value);
      for (const f of flds) props[f.property] = prop(schema, f.property, a[f.field]);
      await notion.createPage(o.database, props, { children: blocks });
      log(`journal: new page for ${day} with ${secs.length} answers`);
      done.push("journal saved");
    }
  }
  const q = await question(ctx, o);
  const notes = [];
  if (a.answer && q.question) notes.push({ question: a.question || q.question, answer: a.answer });
  if (a.inbox) notes.push({ question: "Inbox", answer: a.inbox });
  if (notes.length && o.inbox) {
    const IP = { title: "Name", date: "Date", question: "Question", answer: "Answer", ...(o.inbox.props || {}) };
    const schema = await schemaOf(notion, o.inbox.database);
    for (const n of notes) {
      const props = { [IP.title]: prop(schema, IP.title, n.answer.length > 80 ? n.answer.slice(0, 77) + "..." : n.answer) };
      for (const k of ["date", "question", "answer"]) if (schema[IP[k]]) props[IP[k]] = prop(schema, IP[k], k === "date" ? day : n[k]);
      await notion.createPage(o.inbox.database, props);
    }
    log(`inbox: ${notes.length} new row(s)`);
    done.push(`${notes.length} to inbox`);
  }
  if (!dryRun) {
    if (a.answer && q.question && (!a.question || a.question === q.question)) await env.STATE.put(`job:${ctx.job}:qindex`, JSON.stringify(q.id + 1));
    await env.STATE.put(sig, "1", { expirationTtl: 3 * 86400 });
  }
  return (dryRun ? "Preview, nothing written: " : "Saved: ") + done.join(", ") + ".";
}

export async function handle(request, ctx, o) {
  if (!tokenOk(request, ctx.url, ctx.env)) return textRes("not found", 404);
  const sub = ctx.url.pathname.split("/")[2] || "";
  if (sub === "question" && request.method === "GET") return Response.json(await question(ctx, o));
  if (sub === "" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return textRes("Send JSON.", 400);
    return textRes(await submit(ctx, o, body));
  }
  return textRes("not found", 404);
}
