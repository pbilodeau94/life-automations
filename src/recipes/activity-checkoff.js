// activity-checkoff: when you log a workout on Strava, the matching planned row in Notion
// is marked done (and notion-todoist then closes its task).
//
// Two ways in, use either or both:
//   - polling: run() reads your last few days of Strava activities on its schedule
//   - webhook: Strava calls /<job>/webhook right after an upload (needs the Cloudflare or serve runtime)
//
// options:
//   database   Notion database with the plan
//   props      { title: "Name", date: "Date", status: "Status", type: "Type" }
//   statuses   { open: ["Planned"], done: "Done" }
//   sports     Notion type value -> Strava sport types, e.g.
//              { Ride: ["Ride", "VirtualRide"], Run: ["Run", "TrailRun"], Lift: ["WeightTraining"] }
//   nameMustMatch  types whose Strava activity name must contain the row title (default ["Lift"])
//   minMinutes  ignore shorter activities (default 15)
//   days        how far back run() looks (default 3)
//
// Secrets: STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET, and either STRAVA_REFRESH_TOKEN or a
// one-time connect: open /<job>/connect?key=SETUP_KEY, then /<job>/subscribe?key=SETUP_KEY.
import { addDays, localToday } from "../core/lib.js";
import { schemaOf, prop, val } from "../core/schema.js";

const STRAVA = "https://www.strava.com";
const DEF = { props: { title: "Name", date: "Date", status: "Status", type: "Type" }, statuses: { open: ["Planned"], done: "Done" } };

async function token(ctx) {
  const { env, state } = ctx;
  let t = await state.get("tokens");
  if (!t && env.STRAVA_REFRESH_TOKEN) t = { refresh_token: env.STRAVA_REFRESH_TOKEN, expires_at: 0 };
  if (!t) throw new Error("Strava is not connected: set STRAVA_REFRESH_TOKEN or open /<job>/connect?key=...");
  if (t.access_token && t.expires_at - 300 > Date.now() / 1000) return t.access_token;
  const r = await fetch(`${STRAVA}/oauth/token`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, grant_type: "refresh_token", refresh_token: t.refresh_token }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Strava token refresh failed: HTTP ${r.status}`);
  // tokens are kept even in preview: refreshing is not a write to your data
  await ctx.env.STATE.put(`job:${ctx.job}:tokens`, JSON.stringify({ access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at }));
  return j.access_token;
}

/** Notion type for a Strava activity, or a reason it does not count. */
export function kindOf(a, o) {
  const sport = a.sport_type || a.type || "";
  const kind = Object.entries(o.sports || {}).find(([, list]) => [].concat(list).includes(sport));
  if (!kind) return { why: `sport ${sport} is not in options.sports` };
  if ((a.moving_time || a.elapsed_time || 0) < (o.minMinutes ?? 15) * 60) return { why: `under ${o.minMinutes ?? 15} min` };
  return { kind: kind[0] };
}

/** Marks rows done for the given Strava activities. Returns lines for the log. */
export async function checkoff(ctx, o, activities) {
  const P = { ...DEF.props, ...(o.props || {}) }, S = { ...DEF.statuses, ...(o.statuses || {}) };
  const must = new Set(o.nameMustMatch || ["Lift"]);
  const used = new Set(await ctx.state.get("used", []));
  const fresh = activities.filter((a) => !used.has(String(a.id)));
  if (!fresh.length) { ctx.log("no new activities"); return 0; }
  const schema = await schemaOf(ctx.notion, o.database);
  const days = fresh.map((a) => String(a.start_date_local).slice(0, 10)).sort();
  const rows = await ctx.notion.queryDatabase(o.database, { and: [
    { property: P.date, date: { on_or_after: days[0] } }, { property: P.date, date: { on_or_before: days[days.length - 1] + "T23:59" } }] });
  const taken = new Set();
  let n = 0;
  for (const a of fresh) {
    const day = String(a.start_date_local).slice(0, 10), k = kindOf(a, o);
    if (!k.kind) { ctx.log(`skip ${a.name} (${day}): ${k.why}`); used.add(String(a.id)); continue; }
    const row = rows.find((r) => !taken.has(r.id) && [].concat(S.open).includes(val(r, P.status)) && String(val(r, P.date) || "").slice(0, 10) === day
      && (!P.type || val(r, P.type) === k.kind)
      && (!must.has(k.kind) || String(a.name || "").toLowerCase().includes(String(val(r, P.title)).toLowerCase())));
    if (!row) { ctx.log(`no open ${k.kind} row on ${day} for "${a.name}"`); used.add(String(a.id)); continue; }
    await ctx.notion.updatePage(row.id, { [P.status]: prop(schema, P.status, S.done) });
    taken.add(row.id); used.add(String(a.id)); n++;
    ctx.log(`done: ${val(row, P.title)} ${day} (Strava "${a.name}")`);
  }
  await ctx.state.put("used", [...used].slice(-200));
  ctx.log(`ACTIVITY CHECKOFF: ${n} rows marked done from ${fresh.length} new activities`);
  return 0;
}

export async function run(ctx, o) {
  if (!ctx.notion) throw new Error("needs NOTION_TOKEN");
  const after = Math.floor(Date.parse(addDays(localToday(), -(o.days ?? 3)) + "T00:00:00Z") / 1000);
  const r = await fetch(`${STRAVA}/api/v3/athlete/activities?after=${after}&per_page=50`, { headers: { Authorization: `Bearer ${await token(ctx)}` } });
  if (!r.ok) throw new Error(`Strava activities: HTTP ${r.status}`);
  return checkoff(ctx, o, await r.json());
}

const text = (s, status = 200) => new Response(s, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

export async function handle(request, ctx, o) {
  const { env, url, job } = ctx;
  const path = url.pathname.split("/").slice(2).join("/");
  const base = `${url.origin}/${job}`;
  if (path === "webhook" && request.method === "GET") {
    if (url.searchParams.get("hub.verify_token") !== ctx.setupKey) return text("forbidden", 403);
    return Response.json({ "hub.challenge": url.searchParams.get("hub.challenge") });
  }
  if (path === "webhook" && request.method === "POST") {
    const ev = await request.json().catch(() => null);
    if (!ev || ev.object_type !== "activity" || ev.aspect_type !== "create") return text("ok");
    // Strava wants an answer within 2 seconds, so the work goes on in the background.
    ctx.waitUntil((async () => {
      try {
        const r = await fetch(`${STRAVA}/api/v3/activities/${ev.object_id}`, { headers: { Authorization: `Bearer ${await token(ctx)}` } });
        if (!r.ok) throw new Error(`Strava activity: HTTP ${r.status}`);
        await checkoff(ctx, o, [await r.json()]);
      } catch (e) { ctx.log(`ERROR: ${e.message}`); }
    })());
    return text("ok");
  }
  if (path === "connect" && ctx.authed) {
    const q = new URLSearchParams({ client_id: env.STRAVA_CLIENT_ID, redirect_uri: `${base}/callback`, response_type: "code", approval_prompt: "auto", scope: "activity:read_all", state: ctx.setupKey });
    return Response.redirect(`${STRAVA}/oauth/authorize?${q}`, 302);
  }
  if (path === "callback") {
    if (url.searchParams.get("state") !== ctx.setupKey) return text("forbidden", 403);
    const r = await fetch(`${STRAVA}/oauth/token`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, code: url.searchParams.get("code"), grant_type: "authorization_code" }) });
    const t = await r.json().catch(() => ({}));
    if (!r.ok || !t.refresh_token) return text("Strava did not return a token.", 400);
    await env.STATE.put(`job:${job}:tokens`, JSON.stringify({ access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at }));
    return text(`Strava connected. For instant check-offs, open ${base}/subscribe?key=... once.`);
  }
  if (path === "subscribe" && ctx.authed) {
    const body = new URLSearchParams({ client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, callback_url: `${base}/webhook`, verify_token: ctx.setupKey });
    const r = await fetch(`${STRAVA}/api/v3/push_subscriptions`, { method: "POST", body });
    return text((r.ok ? "Subscribed: Strava will call this worker after every upload.\n" : "Strava said:\n") + (await r.text()), r.ok ? 200 : 400);
  }
  return text("not found", 404);
}
