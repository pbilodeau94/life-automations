// Media Stats chart data (books and movies), pushed as data.json to a GitHub gist that
// dashboards/media.html reads and a Notion embed shows. Reads the live Reading List and
// Movies databases (books arrive from StoryGraph, movies from the letterboxd job).
import { fromProp, nyStamp, nyToday } from "../lib.js";
import { pushGist } from "../gist.js";
import { NOTION, GISTS, BOOK_GOAL } from "../config.js";

const READING_DB = NOTION.READING_DB;
const MOVIES_DB = NOTION.MOVIES_DB;
const DATA_GIST = GISTS.MEDIA;

const normTitle = (t) => (t || "").replace(/\s*\(.*?\)\s*/g, " ").toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const nz = (v) => (v === null || v === undefined ? null : v);
const truthy = (v) => v !== null && v !== undefined && v !== 0 && v !== "";

function dedupeFinished(books) {
  const groups = new Map();
  for (const b of books) if (b.s === "Finished") {
    const k = normTitle(b.t);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(b);
  }
  const out = [];
  for (const rows of groups.values()) {
    rows.sort((x, y) => cmp(x.st == null, y.st == null) || cmp(x.f == null, y.f == null) || cmp(x.f || "", y.f || ""));
    const best = { ...rows[0] };
    for (const r of rows.slice(1)) for (const k of ["r", "p", "f", "st", "a"]) if (!truthy(best[k]) && truthy(r[k])) best[k] = r[k];
    out.push(best);
  }
  return out;
}
const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const pyNum = (v) => (Number.isInteger(v) ? `${v}` : `${v}`); // rating keys, as str(n) in Python

export function build(books, movies, goal, updated) {
  const finished = dedupeFinished(books);
  const dated = finished.filter((b) => b.f).sort((a, b) => cmp(a.f, b.f));
  const year = String(goal.year);
  const thisYear = dated.filter((b) => b.f.startsWith(year));
  const bpm = {};
  for (const b of dated) {
    const m = b.f.slice(0, 7);
    bpm[m] = bpm[m] || { n: 0, pages: 0, titles: [] };
    bpm[m].n++; bpm[m].pages += b.p || 0; bpm[m].titles.push(b.t);
  }
  const bookRatings = {}, statusMix = {}, movieRatings = {}, genreMix = {}, mpm = {};
  for (const b of finished) if (b.r) inc(bookRatings, pyNum(b.r));
  for (const b of books) inc(statusMix, b.s || "Unknown");
  const watched = movies.filter((m) => m.s === "Watched");
  const datedMovies = watched.filter((m) => m.w).sort((a, b) => cmp(a.w, b.w));
  for (const m of datedMovies) {
    const k = m.w.slice(0, 7);
    mpm[k] = mpm[k] || { n: 0, titles: [] };
    mpm[k].n++; mpm[k].titles.push(m.t);
  }
  for (const m of watched) if (m.r) inc(movieRatings, pyNum(m.r));
  for (const m of movies) inc(genreMix, m.g || "Unclassified");
  const rated = finished.filter((b) => b.r).map((b) => b.r);
  return {
    updated,
    goal,
    stats: {
      finishedTotal: finished.length,
      finishedYear: thisYear.length,
      pagesYear: thisYear.reduce((a, b) => a + (b.p || 0), 0),
      undatedFinished: finished.length - dated.length,
      avgBookRating: rated.length ? Math.round((rated.reduce((a, b) => a + b, 0) / rated.length) * 100) / 100 : null,
      currentlyReading: books.filter((b) => b.s === "Currently Reading").map((b) => ({ t: b.t, a: nz(b.a), p: nz(b.p) })),
      wantToRead: statusMix["Want to Read"] || 0,
      moviesWatched: watched.length,
      moviesWatchedYear: datedMovies.filter((m) => m.w.startsWith(year)).length,
      undatedWatches: watched.length - datedMovies.length,
      watchlist: movies.filter((m) => m.s === "Watchlist").length,
    },
    booksPerMonth: Object.keys(bpm).sort().map((k) => ({ m: k, ...bpm[k] })),
    pace: thisYear.map((b, i) => ({ d: b.f, n: i + 1, t: b.t })),
    bookRatings,
    statusMix,
    moviesPerMonth: Object.keys(mpm).sort().map((k) => ({ m: k, ...mpm[k] })),
    movieRatings,
    genreMix: Object.fromEntries(Object.entries(genreMix).sort((a, b) => b[1] - a[1])),
    recentBooks: dated.slice(-8).reverse().map((b) => ({ t: b.t, a: nz(b.a), f: b.f, r: nz(b.r), p: nz(b.p) })),
    recentMovies: datedMovies.slice(-8).reverse().map((m) => ({ t: m.t, y: nz(m.y), w: m.w, r: nz(m.r) })),
  };
}

export async function run({ nc, log, env, dryRun }) {
  const v = (p, n) => (n in p.properties ? fromProp(p.properties[n]) : null);
  const books = (await nc.queryDatabase(READING_DB)).filter((p) => !p.archived && !p.in_trash).map((p) => {
    const b = { t: v(p, "Title") || "Untitled", a: v(p, "Author") || null, s: v(p, "Status"), c: v(p, "Category"), r: v(p, "Rating"), p: v(p, "Page Count"), id: v(p, "StoryGraph ID") || null };
    const f = v(p, "Date Finished"), st = v(p, "Date Started");
    if (f) b.f = f.slice(0, 10);
    if (st) b.st = st.slice(0, 10);
    return b;
  });
  const movies = (await nc.queryDatabase(MOVIES_DB)).filter((p) => !p.archived && !p.in_trash).map((p) => ({
    t: v(p, "Title") || "", s: v(p, "Status"), g: v(p, "Genre"), r: v(p, "Rating"), y: v(p, "Year"),
    w: v(p, "Watch Date") ? v(p, "Watch Date").slice(0, 10) : null, id: v(p, "External ID") || null,
  }));
  const out = build(books, movies, { year: +nyToday().slice(0, 4), books: BOOK_GOAL }, nyStamp().slice(0, 16));
  const s = out.stats;
  log(`media charts: ${s.finishedTotal} finished books (${s.finishedYear} in ${out.goal.year}), ${s.moviesWatched} movies watched, ${s.watchlist} on watchlist [live Notion: ${books.length} books, ${movies.length} movies]`);
  await pushGist(env, DATA_GIST, "data.json", JSON.stringify(out), { dryRun, log });
  return 0;
}
