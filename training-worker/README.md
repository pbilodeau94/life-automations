# training-worker

A training plan that lives in Notion, kept in sync by one small program. It runs on a Cloudflare Worker or as a scheduled task on any machine. Turn features on and off in `FEATURES` in `src/config.js`, or run `npm run setup` to tick them; the Notion to Todoist sync always runs.

- **Sync (every 15 minutes).** Each row of a Notion "Training Schedule" database becomes one Todoist task, and each ride also becomes a planned workout on Intervals.icu (which can push it to Garmin, Wahoo, Zwift and so on). Edit a session in Notion and the task and the ride move with it. Drag a task to another day in Todoist and Notion follows. Check a task off and the row becomes Done; delete it and the row becomes Skipped.
- **Automatic check-off.** When a ride (or a Hevy lift, which Hevy posts to Strava) is uploaded, Strava's webhook calls the worker, which marks the matching Planned row Done and closes its task. Intervals.icu activities and Hevy workouts are also checked on every sync, so nothing depends on the webhook alone.
- **Sunday planner.** Adds next week's sessions to Notion from a default week in `config.js`, skipping anything you already planned. If Intervals.icu shows your form below a floor, or your resting HR up over the last 3 days, the tempo ride is swapped for an easy one.
- **Hevy double progression.** After a logged lift, the routine you did (and its home twin) is updated: when every working set reached the top of the rep range, the load goes up a step and the reps reset to the bottom of the range; otherwise it holds. Each change is explained in the exercise note ("Auto 12/05: up to 105 lb ...") and read back to confirm.

No LLM is involved; it is all plain rules in `src/worker.js`.

## 1. Notion database

Create a database (any name) with these properties. Names and types must match; select options are created as needed.

| Property | Type | Notes |
| --- | --- | --- |
| Session | Title | e.g. "Tempo 3x8", "Upper A" |
| When | Date | with a time for a timed task, without for an all-day one |
| Type | Select | `Lift`, `Ride`, `Run`, `Other` |
| Workout | Select | Lifts: must match a key of `HEVY_ROUTINES` in config (e.g. `Lower`, `Upper A`). Rides: any label (the planner uses it to avoid duplicates). |
| Minutes | Number | task duration and ride length |
| Status | Select | `Planned`, `Done`, `Skipped` |
| Location | Select | `Outside` makes an outdoor Ride on Intervals, anything else a VirtualRide |
| Notes | Text | ride structure in Intervals' workout text, copied to the event |
| Todoist ID | Text | filled by the worker |
| Intervals ID | Text | filled by the worker |
| Last synced | Date | filled by the worker |

Then share the database with your Notion integration (database menu, **Connections**).

## 2. Configure

Edit `src/config.js`: time zone, the database id, the Todoist project id, your Hevy routine ids, your default week, and the progression and recovery settings. Everything there is commented.

```bash
npm install
cp wrangler.example.toml wrangler.toml
npx wrangler login
npx wrangler kv namespace create STATE     # paste the id into wrangler.toml
npm test                                   # offline smoke test
npx wrangler deploy                        # prints https://training-worker.<you>.workers.dev
```

## 3. Secrets

Set each with `npx wrangler secret put NAME` (it prompts; nothing lands in your shell history).

| Secret | Where to get it |
| --- | --- |
| `NOTION_TOKEN` | notion.so/profile/integrations, your internal integration |
| `TODOIST_TOKEN` | Todoist, Settings, Integrations, Developer |
| `SETUP_KEY` | make one up: `openssl rand -hex 24`. Guards the admin routes. |
| `STRAVA_CLIENT_SECRET` | strava.com/settings/api (also put the Client ID in `wrangler.toml`) |
| `INTERVALS_API_KEY` | optional. intervals.icu, Settings, Developer Settings |
| `HEVY_API_KEY` | optional (Hevy Pro). hevy.com/settings?developer |
| `HEVY_WEBHOOK_TOKEN` | optional. Any random string, if you set up Hevy's webhook to `/hevy` |

## 4. Connect Strava (once)

1. In your Strava API application, set **Authorization Callback Domain** to `training-worker.<you>.workers.dev`.
2. Open `https://training-worker.<you>.workers.dev/auth?key=SETUP_KEY` and approve.
3. Open `https://training-worker.<you>.workers.dev/subscribe?key=SETUP_KEY` once. Strava will now notify the worker on every upload.

## Run as a scheduled task instead

Put the secrets in a `.env` file next to `package.json` (`NOTION_TOKEN=...`, one per line), then schedule `npm run tick` every 15 minutes or so (cron, launchd, a Claude scheduled task). A tick runs the sync, Hevy progression, and on Sunday evenings the planner (it never plans a week twice). Also available: `npm run sync`, `node runner/run.js plan --dry`, `node runner/run.js progress --dry`, and `npm run serve` for the HTTP routes. State goes to `.state/training.json` (or `STATE_FILE`).

The Strava webhook needs a public URL, so as a plain scheduled task turn `strava` off; Intervals.icu activities and Hevy workouts still check sessions off on every sync.

## Routes

All admin routes need `?key=SETUP_KEY`.

| Route | What it does |
| --- | --- |
| `/status` | Strava connection, which keys are set, recent webhook events and sync log |
| `/run` | run the sync now and show its log |
| `/plan?dry=1` | preview next week's plan (`force=1` to plan again after it ran) |
| `/progress?dry=1` | preview the next Hevy progression |

The first progression run only marks your existing Hevy workouts as handled, so nothing old is replayed.

## Tuning

- Matching a logged session to a row: rides match a Planned ride on the same day; lifts match when the Hevy or Strava title contains the row's Workout, on the same or next day.
- Cron times are in UTC. If you change them in `wrangler.toml`, change `PLAN_CRON` and `PROGRESS_CRON` in `config.js` to the same strings.
- `MIN_MINUTES` (a `[vars]` entry) ignores short rides and runs; default 15.
- To keep certain lifts from ever going up, set `NEVER_PROGRESS` to a regex on the exercise title.
