// progress: live counters on a Notion page, for yearly goals or any tally ("Books read: 14 / 30").
// Each counter counts rows matching a filter and rewrites one line on the page that starts
// with its label. The rest of the page is yours.
//
// options:
//   page       the page id holding the lines
//   counters   [{ label: "Books read", database, filter, goal: 30, sum: "Minutes" }]
//              filter: Notion filter; "{year}" in it becomes this year, "{yearStart}" Jan 1
//              sum: optional number property to add up instead of counting rows
//   prefix     text that marks our lines (default "Auto · "); lines look like "Auto · Books read: 14 / 30 (47%)"
import { localToday, plain, rich } from "../core/lib.js";
import { val } from "../core/schema.js";

export function lineFor(c, n) {
  const pct = c.goal ? ` (${Math.round((100 * n) / c.goal)}%)` : "";
  return `${c.label}: ${Math.round(n * 10) / 10}${c.goal ? ` / ${c.goal}` : ""}${pct}`;
}
const fill = (f, y) => JSON.parse(JSON.stringify(f || null).replaceAll("{yearStart}", `${y}-01-01`).replaceAll("{year}", y));

export async function run(ctx, o) {
  const { notion, log } = ctx;
  if (!notion) throw new Error("needs NOTION_TOKEN");
  const pre = o.prefix ?? "Auto · ", year = localToday().slice(0, 4);
  const children = await notion.getBlockChildren(o.page);
  const lines = [];
  for (const c of o.counters || []) {
    const rows = await notion.queryDatabase(c.database, fill(c.filter, year) || undefined);
    const n = c.sum ? rows.reduce((s, r) => s + (Number(val(r, c.sum)) || 0), 0) : rows.length;
    const text = pre + lineFor(c, n);
    const existing = children.find((b) => b.type === "paragraph" && plain(b.paragraph.rich_text).startsWith(`${pre}${c.label}:`));
    if (existing && plain(existing.paragraph.rich_text) === text) { lines.push(`${c.label} unchanged`); continue; }
    if (existing) await notion.updateBlock(existing.id, { paragraph: { rich_text: rich(text) } });
    else await notion.appendBlockChildren(o.page, [{ object: "block", type: "paragraph", paragraph: { rich_text: rich(text) } }]);
    lines.push(text.slice(pre.length));
  }
  log(`PROGRESS: ${lines.join("; ")}`);
  return 0;
}
