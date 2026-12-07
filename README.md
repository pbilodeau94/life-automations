# Notion automation kit

Small, rule-based automations that keep Notion at the center of your life admin: a plan that
turns into Todoist tasks, workouts that tick themselves off, feeds that fill your reading and
movie lists, a journal you can dictate to from your watch, weekly reviews and dashboards.

No AI in the loop and no servers to babysit. You pick the pieces you want in one config file,
and it runs on Cloudflare Workers or as a scheduled task on any computer.

It grew out of the system I use every day. This repo is the general version: the same code
and the same rules, with none of my databases, ids or habits baked in. If you don't drink wine
or lift weights, you just don't turn those parts on.

## How it works

```mermaid
flowchart LR
  subgraph You
    phone[Phone or watch Shortcut]
    apps[Todoist, Strava, Hevy, feeds, CSV exports]
  end
  config[config.js<br/>the jobs you chose] --> engine
  engine[engine<br/>schedules, preview mode, logs] --> recipes[recipes]
  recipes <--> notion[(Notion<br/>the master copy)]
  recipes <--> apps
  phone --> recipes
  recipes --> dash[dashboard page<br/>embedded in Notion]
```

A **recipe** is a reusable piece of logic ("sync a database with Todoist"). A **job** is a recipe
plus your options and a schedule. You can use the same recipe many times: one `rss-to-notion` job
for Letterboxd, another for a podcast, a third for a blog.

```js
// config.js
export default {
  timezone: "America/New_York",
  jobs: [
    { name: "tasks", recipe: "notion-todoist", every: "15m",
      options: { database: "env:PLAN_DB", project: "Plan" } },
    { name: "movies", recipe: "rss-to-notion", at: "07:00",
      options: { feed: "https://letterboxd.com/${LETTERBOXD_USER}/rss/", database: "env:MOVIES_DB",
                 map: { Name: "letterboxd:filmTitle", Rating: "letterboxd:memberRating" } } },
  ],
};
```

`"env:NAME"` and `"${NAME}"` are read from your secrets, so config.js holds no ids and you can
share it. `examples/` has complete setups for [fitness](examples/fitness.js),
[books and movies](examples/media.js), [journaling](examples/journal.js) and
[the household](examples/home.js).

## Recipes

| Recipe | What it does | Needs |
|---|---|---|
| `notion-todoist` | Two-way sync of a dated database with a Todoist project. Notion is the master; from Todoist it takes back check-offs (done), deletions (skipped) and date moves. | Todoist |
| `template-planner` | Each week, adds next week's rows from a template: a training plan, chores, a meal rotation. Never adds a row the week already has. | |
| `activity-checkoff` | A Strava upload marks the matching planned row done. Polls on a schedule, or instantly with Strava's webhook. | Strava app |
| `rss-to-notion` | New feed items become rows: Letterboxd, Goodreads, podcasts, YouTube, blogs, releases. | |
| `csv-to-notion` | Keeps a database in step with any CSV export (a collection app, a budget, a published Google Sheet). Never deletes; flags rows that left the export. | |
| `auto-title` | Names untitled rows after their date ("Friday, December 5, 2026"). | |
| `auto-categorize` | Fills an empty select from keyword rules: a pantry by aisle, expenses by category. | |
| `capture` | A private endpoint for a phone or watch Shortcut. Dictated answers go to today's journal page; extra notes go to an inbox database. | |
| `digest` | A weekly or daily review page from your databases. Refreshes its own sections and leaves your notes alone. | |
| `progress` | Live counters on a goals page: "Books read: 14 / 30 (47%)". | |
| `stats` | Counts by month or by property, written to a gist for the [dashboard](dashboard/index.html) you embed in Notion. | GitHub gist |
| `hevy-progression` | Optional extra: double progression for Hevy routines after each logged workout. | Hevy Pro |

Every option is documented at the top of its file in [src/recipes](src/recipes). Writing your
own is one file with `export async function run(ctx, options)`, listed in
[src/recipes/index.js](src/recipes/index.js).

## The rules it follows

These come from running this for my own life and getting burned when I didn't follow them.

1. **Notion is the master.** Other apps are views. Todoist gets a task per row, and only the
   things a phone is good at (check off, delete, move) flow back.
2. **Never overwrite a hand edit.** Recipes fill empty values, append rather than replace, and
   track what they wrote so a change you made is not mistaken for theirs.
3. **Never delete your data.** Rows are marked (Skipped, Gone), not removed.
4. **Preview first.** Every new job runs in preview: it reads everything and logs exactly what it
   would write, but writes nothing. You flip it live when the log looks right.
5. **Idempotent, so retries are safe.** Running a job twice changes nothing the second time. A
   task carries a link to its row, so a lost id is adopted instead of duplicated.
6. **Fix the source, don't add cleanup jobs.** If duplicates appear, the job that made them is
   wrong. There are no "dedupe" or "repair" recipes on purpose.
7. **Webhooks where they exist, polling where they don't.** Strava can call in; feeds are polled.
8. **Rules, not prompts.** Every decision is plain code you can read and test. Nothing is
   guessed by a model, so it costs nothing per run and does the same thing every time.
9. **Secrets live outside the code.** Tokens are environment secrets, never committed, never logged.
10. **Readable logs.** Every run ends with one summary line ("3 created, 1 done, 0 errors"), kept
    for the last 20 runs of each job at `/log?job=NAME`.

## Set it up

You need Node 20+, a Notion account and, for the jobs you pick, the matching apps.

1. **Get the code.** `git clone` this repo, then `npm install`.
2. **Make a Notion integration** at notion.so/my-integrations and copy its token. Open each
   database you'll use, `•••` > Connections, and add the integration. A database id is the
   32-character part of its link.
3. **Pick your jobs.** Edit `config.js` (or copy one from `examples/`). Set `enabled: true` on
   the jobs you want and match property names to your databases.
4. **Add secrets.** Copy `.env.example` to `.env` and fill in only what your jobs use.
   `npm run check` tells you what is missing, without printing any values.
5. **Run a preview.** `npm run job -- tasks` runs one job now and prints what it would do.
6. **Choose where it runs** (below), then make jobs live one at a time with `live: true` or the
   `LIVE_JOBS` variable.

### Option A: Cloudflare Workers

Runs in the cloud on a 5-minute cron, with public routes for Strava and your Shortcut. Use the
**Workers Paid plan ($5/month)**: a full Notion sync can go past the free plan's per-run limits.

```sh
cp wrangler.example.toml wrangler.toml
npx wrangler kv namespace create STATE        # paste the id into wrangler.toml
npx wrangler secret put NOTION_TOKEN          # and each other secret your jobs use
npx wrangler secret put SETUP_KEY             # any long random string
npm run deploy
```

Then open `https://<your-worker>.workers.dev/status?key=SETUP_KEY` to see every job, its mode and
last runs. `/log?job=NAME&key=...` shows a job's log, `/run?job=NAME&key=...` runs it now
(`&dry=1` for a preview). Set `SYNC_ENABLED` to `0` to pause everything.

### Option B: a scheduled task

Same jobs, no cloud account. Call `npm run due` on any schedule: every 5 minutes, hourly or
daily all work, because it catches up on whatever came due since the last call.

```sh
# cron (Linux, macOS)
*/15 * * * * cd /path/to/kit && npm run due >> .state/run.log 2>&1
```

launchd, Windows Task Scheduler, a GitHub Actions schedule or a Claude scheduled task can run
the same command. State is kept in `.state/state.json`. For the Strava webhook or the Shortcut,
`npm run serve` exposes the same routes on localhost (put it behind a tunnel to reach it from
your phone); polling and everything else works without it.

### The Shortcut (for `capture`)

```sh
KIT_URL=https://<your-worker>.workers.dev CAPTURE_TOKEN=... \
python3 tools/make_shortcut.py build/unsigned.shortcut --job journal \
  --choose mood=Great,Good,Fine,Low,Rough --ask happened="What happened today?" --question --inbox
shortcuts sign --mode anyone --input build/unsigned.shortcut --output build/Journal.shortcut
```

Open the signed file on your iPhone; it also runs on Apple Watch.

### The dashboard (for `stats`)

Make a gist with a `data.json` file, give the `stats` job its id, then host
[dashboard/index.html](dashboard/index.html) anywhere (GitHub Pages works) and open it with
`?data=<raw link to data.json>`. Paste that link into Notion with `/embed`.

## Tests

`npm test` runs every recipe against in-memory fakes of Notion, Todoist, Strava, Hevy and
GitHub. No network or accounts needed.

## Layout

```
config.js               your jobs
examples/               complete configs to copy from
src/core/engine.js      schedules, preview mode, logs, HTTP routes
src/core/lib.js         Notion and Todoist clients (paced, retried), time helpers, CSV
src/recipes/            one file per recipe, options documented at the top
src/extras/             optional add-ons (Hevy progression)
runtime/cloudflare.js   Workers entry
runtime/node.js         scheduled-task runner (due, run, all, list, serve)
tools/                  config check, Shortcut builder
dashboard/              chart page for the stats recipe
test/                   fakes and tests
```

## License

MIT. Use it, change it, share what you build.
