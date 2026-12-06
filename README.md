# life-automations

My personal operating system, built on Notion. Notion is the hub where everything lands and where I edit things by hand; Todoist holds the to-dos; a handful of services feed in the data I already create (rides, lifts, films, wine, an evening journal on my watch). Two Cloudflare Workers move the data around on a schedule and through webhooks. No server, no laptop that must stay on, no LLM in the loop.

This repo is the whole system, cleaned up as a template: every ID and preference lives in one `config.js` per worker, and the code is the same code I run.

## The system

```mermaid
flowchart LR
  subgraph Sources
    Strava
    Hevy
    IV[Intervals.icu]
    LB[Letterboxd]
    SG[StoryGraph]
    CT[CellarTracker]
    Shops[Local wine and<br/>whisky shops]
    Sheets[Community whisky<br/>ratings sheets]
    Watch[Apple Watch<br/>Shortcut]
  end

  subgraph CF[Cloudflare Workers]
    TW[training-worker]
    HS[home-sync]
  end

  subgraph Notion
    TS[(Training Schedule)]
    J[(Journal)]
    IN[(Inbox)]
    MV[(Movies)]
    RL[(Reading List)]
    WN[(Wine Cellar, Log,<br/>Wishlist, Purchases)]
    FI[(Wine and<br/>Whisky Finds)]
    MP[(Meal Plan)]
    TR[(Travel, Restaurants)]
    YG[Yearly Goals page]
    DB[Chart embeds]
  end

  TD[Todoist]
  Gist[GitHub gists<br/>data.json]

  Strava -- webhook --> TW
  Hevy --> TW
  TW <--> IV
  TW <--> TS
  TW <--> TD
  TW -- progression --> Hevy

  Watch -- POST --> HS
  LB --> HS
  CT --> HS
  Shops --> HS
  Sheets --> HS
  SG -. separate import .-> RL
  HS <--> J
  HS --> IN
  HS <--> MV
  HS --> WN
  HS --> FI
  HS <--> MP
  HS <--> TR
  HS --> YG
  HS <--> TD
  HS --> Gist --> DB
```

## What happens, day to day

**Training** ([`training-worker/`](training-worker/))
- I plan sessions in the Notion **Training Schedule**. Every 15 minutes each row becomes a Todoist task, and each ride also becomes a structured workout on Intervals.icu, which can send it on to a bike computer or trainer app.
- Moving a task in Todoist moves the Notion row. Finishing a ride or a Hevy lift uploads to Strava, Strava's webhook calls the worker, and the row turns Done and the task closes on its own.
- Sunday evening, next week's sessions are added from my default week. If Intervals.icu shows heavy fatigue or a raised resting heart rate, the hard ride becomes an easy one.
- After each lift, the Hevy routine (gym and home versions) gets double progression: everything at the top of the rep range means more weight next time, otherwise hold.

**Journal and reflection** ([`home-sync/`](home-sync/))
- 9 PM, my Apple Watch asks: how was today, what happened, what mattered, gratitude, tomorrow, plus one rotating question. Dictated answers go into today's **Journal** entry; the rotating answer goes to an **Inbox** that my AI assistant reads later.
- Untitled journal entries get named after their date. Sunday evening a **Week in review** page appears in the Journal: wines opened, books finished, films watched, and the week ahead from my calendar.
- A **Yearly Goals** page keeps its progress bars and counts current (books read, films watched, trips taken and booked, want-to-buy total).

**Books and movies**
- **Letterboxd** diary, films and watchlist mirror into a Notion **Movies** database with genre, rating, watch date and poster.
- **StoryGraph** reading lands in the **Reading List** (that import runs separately and is not in this repo yet).
- A **Media stats** dashboard (books per month, pace to the yearly goal, ratings, genres) is rebuilt daily from both databases and embedded in Notion.

**Wine and whisky**
- My **CellarTracker** cellar, wishlist, drinking log and purchases mirror into four Notion databases, with a cellar snapshot at the top of the Wine page and a **wine dashboard** (styles, regions, vintages, drinking windows, bottles in and out).
- At the start of each quarter a **wine report** page summarizes what I opened and bought.
- Saturdays, two watches scan my local shops: wishlist wines that are in stock, and well-rated whiskies at a fair price for my taste profile. The best few land in **Wine Finds** / **Whisky Finds** with a Todoist task.

**Home**
- **Meal plan**: seven Dinner rows always exist for the coming week, and calendar events, trips and flights mark who is out for dinner and which restaurant.
- **Trip pages**: each upcoming booked trip gets a dining shortlist of the restaurants I saved for that city.
- **Pantry and shopping**: blank categories are filled in, and a shopping list can sync both ways with a Todoist project (with pantry restock when items are bought).

## Design rules

- **Notion wins.** A sync never overwrites a value I set by hand, and never deletes a row.
- **Preview first.** New jobs run in preview (read everything, log what they would write, write nothing) until I turn them on. Planner and progression have `dry=1` previews.
- **Idempotent.** Re-running a job, or two runs overlapping, never creates duplicates.
- **Webhooks over polling** where a service offers them.
- **Rules, not prompts.** Every decision is plain code you can read.
- **Secrets stay in Cloudflare.** Tokens are Worker secrets, never in the repo or the logs.

## Use it yourself

Pick the parts you want; every job works on its own.

| Folder | Contents |
| --- | --- |
| [`training-worker/`](training-worker/) | Notion training plan, Todoist, Intervals.icu, Strava webhook, Sunday planner, Hevy progression |
| [`home-sync/`](home-sync/) | 15 jobs on one cron: journal and watch interview, goals, weekly digest, Letterboxd, media and wine charts, CellarTracker, wine and whisky watches, meal plan, trip dining, pantry, shopping |
| [`home-sync/dashboards/`](home-sync/dashboards/) | the chart pages embedded in Notion (open `media.html` or `wine.html` to see them with sample data) |

You need a free Cloudflare account (home-sync's 15 jobs fit best on Workers Paid, $5 a month, because of per-run limits), Node.js 18+, a Notion integration token, and a Todoist token; the other services only for the jobs that use them. Each folder's README has the Notion schemas, deploy steps and secrets.

```bash
git clone https://github.com/pbilodeau94/life-automations.git
cd life-automations/home-sync            # or training-worker
npm install
cp wrangler.example.toml wrangler.toml   # then follow that folder's README
npm test                                 # offline smoke tests against fake APIs
npx wrangler deploy
```

These are personal tools shared as a template, not a product. Services change their APIs and pages; when something breaks, the `/status` and `/log` routes usually say why. Built with Claude.

## License

[MIT](LICENSE)
