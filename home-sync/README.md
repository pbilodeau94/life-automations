# home-sync

A small job runner for Notion and Todoist. It runs on a Cloudflare Worker (a cron every 5 minutes) or as a scheduled task on any machine, and runs whichever jobs are due at the times in `src/config.js`. Turn features on and off in `FEATURES` in `src/config.js`, or run `npm run setup` to tick them; `npm run check` lists what the turned-on features still need. Every job starts in **preview**: it reads everything and logs what it would write, but writes nothing, until you add it to `LIVE_JOBS`.

| Job | What it does | Needs |
| --- | --- | --- |
| `evening-interview` | An Apple Watch Shortcut asks a few questions each evening (mood, what happened, what mattered, gratitude, tomorrow, plus one rotating question). Dictated answers land in today's journal entry; the rotating answer and any extra note go to an Inbox database. | Journal, Inbox |
| `journal-autotitle` | Names untitled Daily journal entries after their date ("Friday, December 5, 2026"). | Journal |
| `weekly-digest` | Sunday "Week in review" page in the Journal: wines opened, tastings, books finished and in progress, films watched, next week's calendar. | Journal (+ any of Wine Log, Tastings, Reading List, Movies, Calendar) |
| `yearly-goals` | Keeps the progress bars and "Auto count:" lines on a Yearly Goals page current. | Goals page, Reading List, Movies, Travel, Want to Buy |
| `letterboxd` | Mirrors your Letterboxd diary, films and watchlist into a Movies database (genre, rating, watch date, poster). Optional streaming lookup. | Movies |
| `media-charts` | Books and movies stats as data.json in a gist, for `dashboards/media.html`. | Reading List, Movies, a gist |
| `wine-cellar` | Downloads your CellarTracker exports and mirrors cellar, wishlist, drinking log and purchases into Notion, plus a cellar snapshot on the Wine page. | CellarTracker login, 4 wine databases, Wine page |
| `wine-quarter` | First day of each quarter: a report page on what you opened and bought. | Wine page, Wine Log |
| `wine-charts` | Cellar stats as data.json in a gist, for `dashboards/wine.html`. | wine-cellar, a gist |
| `wine-watch` | Weekly: CellarTracker wishlist wines in stock at your shops, best few into Wine Finds plus a Todoist task. | wine-cellar, Wine Finds, shop adapters |
| `whisky-watch` | Weekly: well-rated, fairly priced whiskies at your shops (community ratings sheets, your taste profile), best few into Whisky Finds plus a Todoist task. | Whisky Finds, shop adapters |
| `meal-plan` | Keeps seven Dinner rows for the coming week and marks who is out from calendar events, trips and flights, with the restaurant if it is one you saved. | Meal Plan, Calendar, Travel, Restaurants |
| `trip-dining` | On each upcoming Booked trip page, a "Dining shortlist" of your Wishlist restaurants in that city. | Travel, Restaurants |
| `pantry-categorizer` | Fills a blank Category on Pantry and Shopping List rows from keyword tables. | Pantry, Shopping List |
| `shopping` | Two-way Notion Shopping List and Todoist project, with pantry restock when items are bought. | Shopping List, Pantry, Todoist |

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

**Reading List** (media-charts, yearly-goals, weekly-digest): Title (Title), Author (Text), Status (Select: `Want to Read`, `Currently Reading`, `Finished`), Rating (Number), Page Count (Number), Date Started (Date), Date Finished (Date). Fill it however you track books (a StoryGraph or Goodreads export works).

**Yearly Goals** (a page): headings for each area in `GOAL_SECTIONS` (Career, Finances, ...) with to-dos under them; under a heading containing "Dashboard", one line per area starting with the area name and a colon ("Career: ..."), which the job rewrites as a bar. Any line containing `Auto count:` after "Books", "Movies", "Trips" or "Buy" gets a live count. **Want to Buy**: a title and Price (Number).

**Calendar** (weekly-digest, meal-plan): Name (Title), Date (Date), All Day (Checkbox), Location (Text), Notes (Text), Status (Select). Fill it from your calendar however you like; Notion Calendar or a calendar sync works.

**Meal Plan** (meal-plan): Name (Title), Date (Date), Meal (Select with `Dinner`), Home (Multi-select with one option per `HOUSEHOLD` key), Notes (Text), Restaurant (Relation to Restaurants), Archived (Checkbox), optional Home locked (Checkbox). Travel rows need a People (Multi-select, same keys) property for meal-plan.

**Wine** (wine jobs): a Wine page (the snapshot quotes and quarterly reports go there) and four databases the job fills from CellarTracker:
- Wine Cellar: Name, Vintage (Number), Varietal, Region (Text), Color (Select), Qty, Value, CT Score (Number), optional critic columns RP, WS, JS, Vinous, JR (Number).
- Wine Wishlist: Name, Vintage, Varietal, Region, Country (Text), Color (Select).
- Wine Log: Name, CT ID, Vintage, Varietal, Region, Appellation, Size (Text), Quarter, Color, Style, How (Select), Date (Date), Value, My Score (Number).
- Wine Purchases: Name, CT ID, Vintage, Varietal, Region, Appellation, Size (Text), Year, Color, Style, Store (Select), Purchased, Delivered On (Date), Arrived (Checkbox), Price, Qty, Total, Remaining (Number).

**Wine Finds / Whisky Finds**: the exact properties are `FINDS_PROPS` at the top of `src/jobs/wine_watch.js` and `src/jobs/whisky_watch.js`; Shop options are your shop labels, Verdict needs `New`.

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
| `GITHUB_GIST_TOKEN` | only for the chart jobs: a fine-grained GitHub token with Gists read and write |
| `CT_USERNAME`, `CT_PASSWORD` | only for the wine jobs: your CellarTracker login (used for its CSV export) |

On Cloudflare, plan on Workers Paid ($5 a month): the bigger jobs (wine, whisky, Letterboxd backfills) make more requests per run than the free plan allows.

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

## Run as a scheduled task instead

No Cloudflare needed. Put the secrets in a `.env` file next to `package.json` (`NOTION_TOKEN=...`, one per line, plus `LIVE_JOBS=...`), then schedule:

```bash
npm run due              # runs every job whose time came up since the last run
npm run job -- letterboxd   # one job now (add --force to skip a date gate)
npm run serve            # HTTP routes (/status, /log, /run, the watch interview) on port 8787
```

Run `npm run due` as often as suits you (every 5 minutes, hourly, or daily): jobs whose slot passed since the last run are caught up, in time order. State that Cloudflare keeps in KV goes to `.state/home-sync.json` (or `STATE_FILE`). Examples:

- cron: `*/10 * * * * cd /path/to/home-sync && npm run due >> sync.log 2>&1`
- macOS launchd: a LaunchAgent with `StartInterval` 600 running the same command
- a Claude scheduled task: "In /path/to/home-sync run `npm run due` and tell me about any line with FAILED"

The evening interview needs a URL the phone can reach, so in this mode run `npm run serve` behind a tunnel or reverse proxy, or keep that one feature on Cloudflare.

## 5. Dashboards in Notion

The chart jobs write `data.json` to a gist. `dashboards/media.html` and `dashboards/wine.html` read it: host the `dashboards` folder anywhere static (GitHub Pages, Cloudflare Pages), then in Notion type `/embed` and paste `https://<your-host>/media.html?gist=<github-user>/<gist-id>`. Opened without `?gist=`, the pages show sample data.

## 6. Shops

`src/shops.js` holds adapters for three Massachusetts retailers that publish product feeds (a WooCommerce store API, a Shopify collection feed, an HTML table). They are examples: write an adapter for your own shops that returns `[{ name, price, url }]`, list them in `SHOPS` in config, and keep it polite (a few pages, once a week).

## Adding a job

Write `src/jobs/my_job.js` exporting `async function run({ env, nc, log, dryRun, force })` that returns 0 on success. `nc` is a Notion client whose writes are skipped and logged in preview. Add it to `MODULES` in `src/app.js` and give it times in `SCHEDULE` in `src/config.js`.
