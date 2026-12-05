# life-automations

Two small Cloudflare Workers that keep my training plan and parts of my personal life in sync between Notion, Todoist and a few fitness apps. Notion is the source of truth; everything else is a mirror. They run on Cloudflare's free plan, need no server and nothing on your laptop.

| Folder | What it does |
| --- | --- |
| [`training-worker/`](training-worker/) | A Notion "Training Schedule" database mirrored to Todoist tasks and Intervals.icu planned rides. Strava uploads check sessions off automatically. A Sunday planner adds next week's sessions (and swaps a hard ride for an easy one when recovery looks poor). Hevy routines get double progression after every logged lift. |
| [`home-sync/`](home-sync/) | A small job runner for Notion and Todoist: an Apple Watch "evening interview" that writes to a Notion journal, a two-way shopping list between Notion and Todoist with pantry restock, automatic pantry categories, a Letterboxd to Notion movie log, journal auto-titles, and a dining shortlist on upcoming trip pages. |

Each folder has its own README with the Notion schemas, the deploy steps and the secrets it needs. You can use either one on its own.

## How they behave

- **Notion wins.** A sync never overwrites a value you set by hand, and never deletes a Notion row.
- **Preview first.** home-sync jobs run in preview (read everything, log what they would write, write nothing) until you list them in `LIVE_JOBS`. The training planner and progression have `dry=1` previews.
- **Idempotent.** Re-running a sync, or two runs overlapping, does not create duplicates.
- **No LLM in the loop.** Everything is plain rules you can read in the code.
- **Webhooks over polling** where the service offers them (Strava, Hevy).
- **Secrets stay in Cloudflare.** Tokens are Worker secrets, never in the repo or the logs. Your own IDs and preferences live in one `src/config.js` per worker.

## What you need

- A free [Cloudflare](https://dash.cloudflare.com/sign-up) account and Node.js 18+ (for `npx wrangler`).
- A [Notion internal integration](https://www.notion.so/profile/integrations) token, with your databases shared to it.
- A [Todoist API token](https://app.todoist.com/app/settings/integrations/developer).
- For the training worker, optionally: a [Strava API application](https://www.strava.com/settings/api), an [Intervals.icu](https://intervals.icu/settings) API key, a [Hevy](https://hevy.com/settings?developer) API key (Hevy Pro).

## Quick start

```bash
git clone https://github.com/pbilodeau94/life-automations.git
cd life-automations/training-worker      # or home-sync
npm install
cp wrangler.example.toml wrangler.toml   # then follow that folder's README
npm test                                 # offline smoke test against fake APIs
npx wrangler deploy
```

## Notes

These are personal tools shared as a template, not a product. The APIs they talk to change; if something breaks, the logs (`/status` and `/log` routes) usually say why. Written with help from Claude.

## License

[MIT](LICENSE)
