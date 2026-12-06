// Tiny dependency-free chart helpers for the dashboards. Data comes from a gist:
// open the page as media.html?gist=<github-user>/<gist-id> (the gist holds data.json).
export async function loadData(sample) {
  const g = new URLSearchParams(location.search).get("gist");
  const url = g ? `https://gist.githubusercontent.com/${g}/raw/data.json?t=${Date.now()}` : sample; // no ?gist= : show the sample data
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`could not load ${url} (HTTP ${r.status})`);
  return r.json();
}
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export function tiles(el, items) {
  el.insertAdjacentHTML("beforeend", `<div class="tiles">${items.map(([label, v]) => `<div class="tile"><b>${esc(v ?? "n/a")}</b><span>${esc(label)}</span></div>`).join("")}</div>`);
}
/** Horizontal bars: rows = [{label, n}] */
export function bars(el, title, rows) {
  if (!rows || !rows.length) return;
  const max = Math.max(...rows.map((r) => r.n), 1);
  el.insertAdjacentHTML("beforeend", `<section><h2>${esc(title)}</h2>${rows.map((r) => `<div class="bar"><span>${esc(r.label)}</span><i style="width:${(100 * r.n) / max}%"></i><em>${esc(r.n)}</em></div>`).join("")}</section>`);
}
/** Vertical columns over time: rows = [{label, n, tip}] */
export function columns(el, title, rows) {
  if (!rows || !rows.length) return;
  const max = Math.max(...rows.map((r) => r.n), 1);
  el.insertAdjacentHTML("beforeend", `<section><h2>${esc(title)}</h2><div class="cols">${rows.map((r) => `<div title="${esc(r.tip || `${r.label}: ${r.n}`)}"><i style="height:${Math.max(0, (100 * r.n) / max)}%"></i><span>${esc(r.label)}</span></div>`).join("")}</div></section>`);
}
export function list(el, title, items) {
  if (!items || !items.length) return;
  el.insertAdjacentHTML("beforeend", `<section><h2>${esc(title)}</h2><ul>${items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></section>`);
}
export const css = `
body{font:14px/1.4 -apple-system,system-ui,sans-serif;margin:16px;color:#222;background:#fff}
@media (prefers-color-scheme:dark){body{color:#ddd;background:#191919}.tile{background:#252525!important}i{background:#6aa9e9!important}}
h1{font-size:18px;margin:0 0 4px}small{color:#888}h2{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:#888;margin:20px 0 8px}
.tiles{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.tile{background:#f4f4f4;border-radius:8px;padding:8px 12px;min-width:90px}.tile b{display:block;font-size:20px}.tile span{color:#888;font-size:12px}
.bar{display:grid;grid-template-columns:140px 1fr 40px;align-items:center;gap:8px;margin:3px 0}.bar span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bar i{display:block;height:12px;background:#2f6fb5;border-radius:3px}.bar em{font-style:normal;color:#888}
.cols{display:flex;align-items:flex-end;gap:3px;height:120px}.cols div{flex:1;display:flex;flex-direction:column;justify-content:flex-end;height:100%;min-width:8px}.cols i{display:block;background:#2f6fb5;border-radius:3px 3px 0 0}.cols span{font-size:9px;color:#888;text-align:center;overflow:hidden;white-space:nowrap}
ul{margin:0;padding-left:18px}`;
