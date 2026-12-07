// notion-todoist: two-way sync between a Notion database and a Todoist project.
// Notion is the master. Each row with a date and an open status becomes one task. From
// Todoist it takes back only what a phone is good for: checking a task off (row -> done),
// deleting it (row -> skipped) and moving its date (row's date moves).
//
// options:
//   database   Notion database id
//   project    Todoist project id (or name: it is created if missing)
//   section    optional section name inside the project
//   props      { title: "Name", date: "Date", status: "Status", notes: "Notes", taskId: "Todoist ID" }
//              taskId must be a text property; notes is optional
//   statuses   { open: ["Planned", "To do"], done: "Done", skipped: "Skipped" }
//   prefix     optional property whose value starts the task name ("Lift · Upper body")
//   lookbackDays  rows dated before today minus this are left alone (default 14)
//
// Safe by design: a task is matched to its row by the Notion link in its description, so
// a lost id or an overlapping run adopts the task instead of making a second one. Tasks
// the sync did not make are never touched.
import { TZ, addDays, compact, localDate, localOffset, localToday } from "../core/lib.js";
import { schemaOf, prop, val } from "../core/schema.js";

const DEF_PROPS = { title: "Name", date: "Date", status: "Status", notes: null, taskId: "Todoist ID" };
const DEF_STATUS = { open: ["Planned", "To do", "Not started"], done: "Done", skipped: "Skipped" };

export const linkOf = (pageId) => `https://www.notion.so/${compact(pageId)}`;

/** "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" in local time, from a Notion date start. */
export function dueKeyOfDate(start) {
  if (!start) return null;
  if (start.length <= 10) return start;
  if (/Z$|[+-]\d\d:\d\d$/.test(start)) {
    const d = new Date(start), day = localDate(start);
    const hm = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
    return `${day}T${hm}`;
  }
  return start.slice(0, 16);
}
export function dueKeyOfTask(task) {
  const d = (task && task.due) || {};
  const raw = d.datetime || d.date;
  if (!raw) return null;
  if (!raw.includes("T")) return raw;
  return /Z$|[+-]\d\d:\d\d$/.test(raw) ? dueKeyOfDate(raw) : raw.slice(0, 16);
}

export async function run(ctx, o) {
  const { notion, todoist, log, state } = ctx;
  if (!notion || !todoist) throw new Error("needs NOTION_TOKEN and TODOIST_TOKEN");
  const P = { ...DEF_PROPS, ...(o.props || {}) }, S = { ...DEF_STATUS, ...(o.statuses || {}) };
  const open = [].concat(S.open);
  const schema = await schemaOf(notion, o.database);
  for (const k of ["title", "date", "status", "taskId"]) if (!schema[P[k]]) throw new Error(`props.${k}: no property "${P[k]}" in the database`);

  // project and section
  let projectId = o.project;
  if (!/^[0-9a-zA-Z]{6,}$/.test(String(projectId)) || /\s/.test(projectId)) projectId = (await todoist.ensureProject(o.project)).id;
  const sectionId = o.section ? (await todoist.ensureSection(o.section, projectId)).id : undefined;

  const since = addDays(localToday(), -(o.lookbackDays ?? 14));
  const pages = await notion.queryDatabase(o.database, { property: P.date, date: { on_or_after: since } });
  const openTasks = String(projectId).startsWith("dry-") ? [] : await todoist.tasks(projectId);
  const tasks = new Map(openTasks.map((t) => [String(t.id), t]));
  const ledger = await state.get("ledger", {});
  const c = { created: 0, updated: 0, done: 0, skipped: 0, moved: 0, closed: 0, errors: 0 };
  // Returns the page's new last_edited_time, so our own writes are not mistaken for hand edits.
  const write = async (page, props) => { const r = await notion.updatePage(page.id, props); return (r && r.last_edited_time) || page.last_edited_time; };

  for (const page of pages) {
    const title = val(page, P.title), start = val(page, P.date), status = val(page, P.status);
    if (!title || !start) continue;
    const led = ledger[page.id] || {};
    let tid = val(page, P.taskId) || led.task || "";
    try {
      let task = tid ? tasks.get(String(tid)) : null;
      if (!task) task = [...tasks.values()].find((t) => (t.description || "").includes(linkOf(page.id))) || null;
      if (!task && tid) {
        const t = await todoist.getTask(tid); // gone from the open list: checked off or deleted?
        if (t && !t.is_deleted) task = t;
      }
      const edited = page.last_edited_time !== led.edited;

      if (status === S.done) { if (task && !task.checked) { await todoist.closeTask(task.id); c.closed++; } ledger[page.id] = { ...led, edited: page.last_edited_time }; continue; }
      if (status === S.skipped) { if (task && !task.checked) { await todoist.deleteTask(task.id); c.closed++; } ledger[page.id] = { ...led, edited: page.last_edited_time }; continue; }
      if (!open.includes(status)) continue;

      if (task && task.checked) {
        const ed = await write(page, { [P.status]: prop(schema, P.status, S.done) });
        log(`done (checked in Todoist): ${title}`); c.done++;
        ledger[page.id] = { ...led, edited: ed }; continue;
      }
      if (tid && !task && led.task === String(tid) && !edited) {
        const ed = await write(page, { [P.status]: prop(schema, P.status, S.skipped) });
        log(`skipped (deleted in Todoist): ${title}`); c.skipped++;
        ledger[page.id] = { ...led, edited: ed }; continue;
      }
      let when = start, ed = page.last_edited_time;
      const tdDue = dueKeyOfTask(task);
      if (task && !edited && led.due && tdDue && tdDue !== led.due) {
        when = tdDue.includes("T") ? `${tdDue}:00${localOffset(tdDue)}` : tdDue;
        ed = await write(page, { [P.date]: prop(schema, P.date, when) });
        log(`moved in Todoist: ${title} -> ${tdDue}`); c.moved++;
      }
      const due = dueKeyOfDate(when);
      const pre = o.prefix ? val(page, o.prefix) : null;
      const notes = P.notes ? val(page, P.notes) : "";
      const body = {
        content: pre ? `${pre} · ${title}` : title,
        description: [notes, `Edit in Notion: ${linkOf(page.id)}`].filter(Boolean).join("\n\n"),
        due_string: due.replace("T", " "), due_lang: "en",
      };
      if (!task) {
        task = await todoist.addTask(body.content, { ...body, project_id: projectId, section_id: sectionId });
        log(`created task: ${body.content} ${body.due_string}`); c.created++;
      } else if (task.content !== body.content || (task.description || "") !== body.description || tdDue !== due) {
        task = { ...task, ...(await todoist.updateTask(task.id, body)) };
        log(`updated task: ${body.content} ${body.due_string}`); c.updated++;
      }
      if (String(task.id) !== String(val(page, P.taskId) || "") && !String(task.id).startsWith("dry-")) ed = await write(page, { [P.taskId]: prop(schema, P.taskId, String(task.id)) });
      ledger[page.id] = { edited: ed, task: String(task.id), due };
    } catch (e) { c.errors++; log(`ERROR ${title}: ${e.message}`); }
  }
  await state.put("ledger", ledger);
  log(`NOTION-TODOIST: ${Object.entries(c).map(([k, v]) => `${v} ${k}`).join(", ")}, ${pages.length} rows`);
  return c.errors ? 1 : 0;
}
