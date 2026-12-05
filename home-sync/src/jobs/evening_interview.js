// Evening interview: answers dictated on an Apple Watch (an iOS/watchOS Shortcut)
// arrive as one POST. Journal answers go to today's Daily entry in the Journal;
// answers meant for your assistant go to the Inbox database (Status = New), where you
// or an AI assistant can read them later and mark them Filed.
//
// Routes (token = INTERVIEW_TOKEN secret, as ?token= or "Authorization: Bearer"):
//   GET  /interview/question   today's rotating question, JSON {question, id}
//   POST /interview            JSON body, see FIELDS below; returns a short text for the watch
//
// Never overwrites a hand-set value: on an existing Daily page Mood and Highlight are
// filled only when empty, and the answers are appended at the end of the page.
// Answer text is never written to logs.
import { fromProp, nyNow, addDays, rich, toProp } from "../lib.js";
import { titleFor } from "./journal_autotitle.js";
import { NOTION, INTERVIEW_QUESTIONS } from "../config.js";

const JOURNAL_DB = NOTION.JOURNAL_DB;
const INBOX_DB = NOTION.INBOX_DB;
const MOODS = ["😄 Great", "🙂 Good", "😐 Fine", "😕 Low", "😞 Rough"];
const SKIP = /^\s*(skip|nothing|none|no|nope|pass|n\/a)\.?\s*$/i;

// Journal sections, in the Daily Entry template's order.
const SECTIONS = [
  ["happened", "What happened today"],
  ["mattered", "What mattered most"],
  ["grateful", "Grateful for"],
  ["forward", "Looking forward to"],
];

// The rotating question list lives in config.js (INTERVIEW_QUESTIONS).
export const QUESTIONS = INTERVIEW_QUESTIONS;

const FIELDS = ["mood", "happened", "mattered", "grateful", "forward", "question", "answer", "context"];

/** The journal day: answers given before 4 AM belong to the previous day. */
export function journalDate(date = new Date()) {
  const n = nyNow(date);
  return n.hour < 4 ? addDays(n.date, -1) : n.date;
}

export async function currentQuestion(env) {
  const i = +((await env.STATE.get("interview:qindex")) || 0);
  return { id: i % QUESTIONS.length, question: QUESTIONS[i % QUESTIONS.length] };
}

const clean = (v) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s && !SKIP.test(s) ? s.slice(0, 6000) : "";
};

export function normalize(body) {
  const out = {};
  for (const f of FIELDS) out[f] = clean(body[f]);
  // the watch menu sends a word; accept "Good", "🙂 Good", "good"
  const m = out.mood.toLowerCase();
  out.mood = MOODS.find((o) => o.toLowerCase().includes(m) && m) || "";
  return out;
}

const para = (t) => ({ object: "block", type: "paragraph", paragraph: { rich_text: rich(t) } });
const h1 = (t) => ({ object: "block", type: "heading_1", heading_1: { rich_text: rich(t) } });
const h3 = (t) => ({ object: "block", type: "heading_3", heading_3: { rich_text: rich(t) } });
const numbered = (t) => ({ object: "block", type: "numbered_list_item", numbered_list_item: { rich_text: rich(t) } });
const body = (key, t) => (key === "grateful" ? numbered(t) : para(t));

async function hash(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Writes one interview. Returns {reply, lines} where reply is the short text shown on the watch. */
export async function submit({ env, nc, log, dryRun, raw, now = new Date() }) {
  const a = normalize(raw || {});
  const day = journalDate(now);
  const journalKeys = SECTIONS.map(([k]) => k).filter((k) => a[k]);
  if (!a.mood && !journalKeys.length && !a.answer && !a.context) {
    log("nothing to save (all answers empty or skipped)");
    return { reply: "Nothing to save." };
  }

  // A retried Shortcut must not write twice.
  const sig = await hash(day + JSON.stringify(a));
  const seenKey = `interview:seen:${sig}`;
  if (!dryRun && (await env.STATE.get(seenKey))) {
    log("same answers already saved, skipped");
    return { reply: "Already saved." };
  }

  // ---- Journal
  let journalNote = "";
  if (a.mood || journalKeys.length) {
    const existing = await nc.queryDatabase(JOURNAL_DB, {
      and: [{ property: "Type", select: { equals: "Daily" } }, { property: "Date", date: { equals: day } }],
    });
    if (existing.length) {
      const page = existing[0];
      const props = {};
      if (a.mood && !fromProp(page.properties.Mood)) props.Mood = toProp("select", a.mood);
      if (a.mattered && !fromProp(page.properties.Highlight)) props.Highlight = toProp("rich_text", a.mattered);
      if (Object.keys(props).length) await nc.updatePage(page.id, props);
      const blocks = [h1("Evening interview")];
      for (const [k, label] of SECTIONS) if (a[k]) blocks.push(h3(label), body(k, a[k]));
      if (blocks.length > 1) await nc.appendBlockChildren(page.id, blocks);
      if (existing.length > 1) log(`NOTE: ${existing.length} Daily entries on ${day}; used the first`);
      log(`journal: appended ${journalKeys.length} answers to existing entry ${page.id}; set ${Object.keys(props).join(", ") || "no properties"}`);
      journalNote = "added to today's entry";
    } else {
      const props = {
        Name: toProp("title", titleFor(day)),
        Date: toProp("date", day),
        Type: toProp("select", "Daily"),
      };
      if (a.mood) props.Mood = toProp("select", a.mood);
      if (a.mattered) props.Highlight = toProp("rich_text", a.mattered);
      const blocks = [];
      for (const [k, label] of SECTIONS) {
        blocks.push(h1(label));
        if (a[k]) blocks.push(body(k, a[k]));
      }
      await nc.createPage(JOURNAL_DB, props, { children: blocks });
      log(`journal: created Daily entry for ${day} with ${journalKeys.length} answers${a.mood ? " and mood" : ""}`);
      journalNote = "journal saved";
    }
  }

  // ---- Inbox
  const inbox = [];
  const q = await currentQuestion(env);
  if (a.answer) inbox.push({ question: a.question || q.question, answer: a.answer });
  if (a.context) inbox.push({ question: "Anything new your assistant should know?", answer: a.context });
  for (const it of inbox) {
    await nc.createPage(INBOX_DB, {
      Name: toProp("title", it.answer.length > 80 ? it.answer.slice(0, 77) + "..." : it.answer),
      Date: toProp("date", day),
      Question: toProp("rich_text", it.question),
      Answer: toProp("rich_text", it.answer),
      Status: toProp("select", "New"),
    });
  }
  if (inbox.length) log(`inbox: ${inbox.length} new row(s)`);

  if (!dryRun) {
    // move to the next rotating question only once the current one was answered
    if (a.answer && (!a.question || a.question === q.question)) await env.STATE.put("interview:qindex", String(q.id + 1));
    await env.STATE.put(seenKey, "1", { expirationTtl: 3 * 86400 });
  }
  const parts = [journalNote, inbox.length ? `${inbox.length} inbox note${inbox.length > 1 ? "s" : ""}` : ""].filter(Boolean);
  return { reply: (dryRun ? "Preview only, nothing written: " : "Saved: ") + parts.join(", ") + "." };
}
