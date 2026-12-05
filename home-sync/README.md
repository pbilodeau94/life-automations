# home-sync

A small job runner on one Cloudflare Worker. A cron fires every 5 minutes and runs whichever jobs are due at the times in `src/config.js`. Every job starts in **preview**: it reads everything and logs what it would write, but writes nothing, until you add it to `LIVE_JOBS`.

| Job | What it does |
| --- | --- |
| `evening-interview` | An Apple Watch Shortcut asks a few questions each evening (mood, what happened, what mattered, gratitude, tomorrow, plus one rotating question). Dictated answers land in today's Notion journal entry; the rotating answer and any extra note go to an Inbox database. |
| `journal-autotitle` | Names untitled Daily journal entries after their date ("Friday, December 5, 2026"). |
| `shopping` | Two-way Notion Shopping List and Todoist project. Add by voice to Todoist on the phone and it appears in Notion; check it off and Notion marks it Bought and restocks the matching Pantry row. |
| `pantry-categorizer` | Fills a blank Category on Pantry and Shopping List rows from keyword tables. |
| `letterboxd` | Mirrors your Letterboxd diary, films and watchlist into a Notion Movies database (genre, rating, watch date, poster). Optional streaming lookup. |
| `trip-dining` | On each upcoming Booked trip page, keeps a "Dining shortlist" section listing your Wishlist restaurants in that city. |

The jobs never overwrite a value you set by hand and never delete Notion rows.

## 1. Notion databases

Create only the ones for the jobs you want. Names and types must match. Share each database with your Notion integration (database menu, **Connections**), then put its id in `src/config.js`.

**Journal** (evening-interview, journal-autotitle)

| Property | Type | Notes |
| --- | --- | --- |
| Name | Title | |
| Date | Date | |
| Type | Select | `Daily` (other types are ignored) |
| Mood | Select | `😄 Great`, `🙂 Good`, `😐 Fine`, `😕 Low`, `😞 Rough` |
| Highlight | Text | filled from "what mattered most" if empty |

**Inbox** (evening-interview): Name (Title), Date (Date), Question (Text), Answer (Text), Status (Select: `New`, `Filed`). New answers arrive as `New`; mark them `Filed` when you have dealt with them. It also works well as a queue for an AI assistant to read.

**Shopping List** (shopping, pantry-categorizer)

| Property | Type | Notes |
| --- | --- | --- |
| Item | Title | |
| Status | Select or Status | needs `To Buy` and `Bought`; `In Cart` and `Skipped` are used if present |
| Qty | Text | optional, shown in the task title |
| Store | Select | optional; anything but `Any` is shown as `[Store]` |
| Note | Text | optional, becomes the task description |
| Category | Select | for pantry-categorizer. Options it knows: Produce, Protein, Dairy & Eggs, Bakery, Frozen, Pantry & Dry Goods, Condiments & Sauces, Snacks, Beverages, Household, Personal Care, Other |

**Pantry** (shopping restock, pantry-categorizer): Item (Title), Stock Level (Select: `Stocked`, `Low`, `Out`), Category (Select; known options: Protein, Produce, Grains, Pasta & Noodles, Flour & Baking, Oils & Stocks, Condiments & Sauces, Nuts, Spices, Snacks, Dessert, Tea & Coffee, Pre-made meals). Categories you do not create are simply skipped.

**Movies** (letterboxd): Title (Title), Status (Select: `Watched`, `Watchlist`), Year (Number), Rating (Number), Watch Date (Date), Letterboxd URL (URL), External ID (Text), Genre (Select, e.g. Drama, Comedy, Thriller, Sci-Fi), Streaming On (Multi-select, e.g. Netflix, Max, Prime Video).

**Travel** (trip-dining): a title, Status (Select with `Booked`), Date (Date range), Places (Text; the part before the first comma is the city).

**Restaurants** (trip-dining): Name (Title), City (Text), Status (Select with `Wishlist`), Cuisine (Select or Text), What to order (Text).

## 2. Configure and deploy

Edit `src/config.js` (time zone, database ids, Letterboxd username, interview questions, job times). Then:

```bash
npm install
cp wrangler.example.toml wrangler.toml
npx wrangler login
npx wrangler kv namespace create STATE     # paste the id into wrangler.toml
npm test                                   # offline smoke test
npx wrangler deploy                        # prints https://home-sync.<you>.workers.dev
```

Secrets, each with `npx wrangler secret put NAME`:

| Secret | Notes |
| --- | --- |
| `NOTION_TOKEN` | your Notion internal integration token |
| `TODOIST_TOKEN` | only for `shopping` |
| `SETUP_KEY` | make one up (`openssl rand -hex 24`); guards `/status`, `/log`, `/run` |
| `INTERVIEW_TOKEN` | make one up; the Shortcut sends it |

## 3. Go live one job at a time

```
https://home-sync.<you>.workers.dev/run?job=letterboxd&key=SETUP_KEY     # run now (preview)
https://home-sync.<you>.workers.dev/log?job=letterboxd&key=SETUP_KEY     # last runs, full text
https://home-sync.<you>.workers.dev/status?key=SETUP_KEY                 # every job at a glance
```

When a preview looks right, add the job to `LIVE_JOBS` in `wrangler.toml` (comma separated, or `all`) and deploy again. `SYNC_ENABLED = "0"` pauses the cron.

The first `shopping` run only records a starting point, so tasks already in the Todoist project are not imported.

## 4. Evening interview Shortcut (Apple Watch)

`tools/make_shortcut.py` builds the Shortcut with your worker URL and token inside. On a Mac:

```bash
mkdir -p build
WORKER_URL=https://home-sync.<you>.workers.dev \
INTERVIEW_TOKEN='the token you set' \
python3 tools/make_shortcut.py build/unsigned.shortcut
shortcuts sign --mode anyone --input build/unsigned.shortcut --output "build/Evening interview.shortcut"
open "build/Evening interview.shortcut"      # click Add Shortcut
```

It syncs to iPhone and Watch through iCloud (on the iPhone: Shortcuts, long-press it, Details, Show on Apple Watch). Each question is a two-item menu, Answer (starts dictation) or Skip, because the Watch shows a menu's prompt but hides Ask for Input prompts. Answers given before 4 AM count for the previous day, and a retried submit is not saved twice. The built file contains your token, so do not share or commit it (`build/` is gitignored). If you rotate `INTERVIEW_TOKEN`, rebuild the Shortcut.

## Adding a job

Write `src/jobs/my_job.js` exporting `async function run({ env, nc, log, dryRun, force })` that returns 0 on success. `nc` is a Notion client whose writes are skipped and logged in preview. Add it to `MODULES` in `src/index.js` and give it times in `SCHEDULE` in `src/config.js`.
