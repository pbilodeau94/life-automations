// Your settings. None of these are secrets (Notion database ids, names, times),
// but they are yours, so this file is the only one you should need to edit.
// Secrets (tokens) go in Cloudflare with `wrangler secret put`, never here.
//
// A Notion database id is the 32-character hex string in the database's URL:
// https://www.notion.so/yourname/0123456789abcdef0123456789abcdef?v=...
// Share every database below with your Notion integration (... menu > Connections).

// ---------------------------------------------------------------- features
// Turn on the features you want (true) and off the ones you don't (false), or run
// `npm run setup` to pick them interactively. Turned-off jobs never run and need no setup.
// `npm run check` lists what each turned-on feature still needs.
export const FEATURES = {
  // Journal
  "evening-interview": true,
  "journal-autotitle": true,
  "weekly-digest": true,
  // Goals
  "yearly-goals": true,
  // Books and movies
  "letterboxd": true,
  "media-charts": true,
  // Wine and whisky
  "wine-cellar": true,
  "wine-quarter": true,
  "wine-charts": true,
  "wine-watch": true,
  "whisky-watch": true,
  // Home
  "meal-plan": true,
  "trip-dining": true,
  "pantry-categorizer": true,
  "shopping": true,
};

// IANA time zone used for "today", job times and journal dates.
export const TZ = "America/New_York";

export const NOTION = {
  JOURNAL_DB: "REPLACE_WITH_JOURNAL_DATABASE_ID",           // evening-interview, journal-autotitle
  INBOX_DB: "REPLACE_WITH_INBOX_DATABASE_ID",               // evening-interview (notes for your assistant)
  SHOPPING_DB: "REPLACE_WITH_SHOPPING_LIST_DATABASE_ID",    // shopping, pantry-categorizer
  PANTRY_DB: "REPLACE_WITH_PANTRY_DATABASE_ID",             // shopping (restock), pantry-categorizer
  MOVIES_DB: "REPLACE_WITH_MOVIES_DATABASE_ID",             // letterboxd
  TRAVEL_DB: "REPLACE_WITH_TRAVEL_DATABASE_ID",             // trip-dining
  RESTAURANTS_DB: "REPLACE_WITH_RESTAURANTS_DATABASE_ID",   // trip-dining, meal-plan
  READING_DB: "REPLACE_WITH_READING_LIST_DATABASE_ID",      // media-charts, yearly-goals, weekly-digest
  GOALS_PAGE: "REPLACE_WITH_YEARLY_GOALS_PAGE_ID",          // yearly-goals (a page, not a database)
  BUY_DB: "REPLACE_WITH_WANT_TO_BUY_DATABASE_ID",           // yearly-goals
  CALENDAR_DB: "REPLACE_WITH_CALENDAR_DATABASE_ID",         // weekly-digest, meal-plan
  MEAL_DB: "REPLACE_WITH_MEAL_PLAN_DATABASE_ID",            // meal-plan
  TASTINGS_DB: "REPLACE_WITH_TASTINGS_DATABASE_ID",         // weekly-digest (optional)
  WINE_PAGE: "REPLACE_WITH_WINE_CELLAR_PAGE_ID",            // wine-cellar, wine-quarter (a page)
  WINE_CELLAR_DB: "REPLACE_WITH_WINE_CELLAR_DATABASE_ID",   // wine-cellar
  WINE_WISHLIST_DB: "REPLACE_WITH_WINE_WISHLIST_DATABASE_ID", // wine-cellar
  WINE_LOG_DB: "REPLACE_WITH_WINE_LOG_DATABASE_ID",         // wine-cellar, wine-quarter, weekly-digest
  WINE_PURCHASES_DB: "REPLACE_WITH_WINE_PURCHASES_DATABASE_ID", // wine-cellar
  WINE_FINDS_DB: "REPLACE_WITH_WINE_FINDS_DATABASE_ID",     // wine-watch
  WHISKY_FINDS_DB: "REPLACE_WITH_WHISKY_FINDS_DATABASE_ID", // whisky-watch
};

// GitHub gists that hold dashboard data (data.json), read by the chart pages in
// /dashboards. Create a gist with a file named data.json, put its id here.
export const GISTS = {
  MEDIA: "REPLACE_WITH_MEDIA_GIST_ID",  // media-charts
  WINE: "REPLACE_WITH_WINE_GIST_ID",    // wine-charts
};

// Yearly goals: books you aim to finish this year (media-charts, yearly-goals).
export const BOOK_GOAL = 12;
// Yearly goals page: the five areas with a progress bar each (see README).
export const GOAL_SECTIONS = ["Career", "Finances", "Health", "Relationships", "Learning"];

// Meal plan: who eats at home. key = the option in the Meal Plan "Home" multi-select;
// names = how that person appears in calendar event titles.
export const HOUSEHOLD = [
  { key: "A", names: ["Alex"] },
  { key: "B", names: ["Sam"] },
];
// Calendar words that mean the event is work (attributed to the first person only).
export const WORK_WORDS = ["work", "department", "faculty", "conference", "symposium", "office"];
// Home airport (IATA) and words for your home city, to spot a flight that skips dinner.
export const HOME_AIRPORT = "BOS";
export const HOME_CITY_WORDS = ["boston", "south station", "back bay"];

// Wine and whisky watches: shops to scan. Adapters live in src/shops.js; the three
// included are Massachusetts retailers with public product feeds. Replace them with yours.
export const SHOPS = ["norfolk", "gordons", "federal"];
// Whisky watch preferences.
export const WHISKY = {
  PRICE_CAP: 260,           // max bottle price
  MIN_RATING: 85,           // community average rating (0-100)
  MIN_RATINGS: 5,           // at least this many ratings
  NO_AMERICAN: true,        // skip bourbon, rye and other American whiskey
  OWNED: [],                // bottles you already own (lowercase name fragments)
  WANT_DISTILLERIES: [],    // distilleries you want to try (flagged in the notes)
  PROFILE: {                // taste buckets, matched on the name; picks favour these
    peated: ["ardbeg", "laphroaig", "lagavulin", "caol ila", "bowmore", "octomore", "port charlotte", "kilchoman", "talisker", "springbank", "peat"],
    sherried: ["glendronach", "glenfarclas", "a'bunadh", "glenallachie", "tamdhu", "benriach", "mortlach", "oloroso", "pedro ximenez", "sherry"],
    japanese: ["yamazaki", "hakushu", "hibiki", "nikka", "yoichi", "miyagikyo", "chichibu", "mars "],
  },
};

// Todoist project the shopping list mirrors to (created if missing).
export const SHOPPING_PROJECT = "Groceries";

// Your public Letterboxd username (letterboxd.com/<username>/).
export const LETTERBOXD_USER = "REPLACE_WITH_LETTERBOXD_USERNAME";
// Fill "Streaming On" for new watchlist films from JustWatch's public web API.
// That API is unofficial and may change; leave false unless you want it.
export const JUSTWATCH_LOOKUP = false;
export const JUSTWATCH_COUNTRY = "US";

// Evening interview: one of these is asked each evening, in order. The next one comes
// up only after the current one has been answered. Write your own.
export const INTERVIEW_QUESTIONS = [
  "What took most of your energy this week, and is that where you want it?",
  "What is a habit you are trying to build or break right now?",
  "What is one goal for the next month?",
  "How are you sleeping lately, and what helps?",
  "What does a good weekend look like for you right now?",
  "What are you reading, watching or listening to, and is it worth finishing?",
  "What is a decision you are putting off, and what would make it easier?",
  "Which recurring task would you most like to hand off?",
  "What is something you learned this week?",
  "Who is someone you want to stay in touch with better?",
  "What made today harder than it needed to be?",
  "What would make next week feel like a win?",
  "What is one thing you want to say no to more often?",
  "What is a memory from this week you want to keep?",
];

// When each job runs: [hour, minute] in TZ. days: weekdays, 0 = Sunday (omit for daily).
// The cron fires every 5 minutes, so minutes are rounded down to a 5-minute slot.
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
export const SCHEDULE = {
  "journal-autotitle": { times: range(8, 23).map((h) => [h, 10]) },
  "letterboxd": { times: [[8, 45]] },
  "pantry-categorizer": { times: [[9, 10]] },
  "shopping": { times: range(7, 22).map((h) => [h, 0]) },
  "trip-dining": { times: [[9, 15]], days: [1] },
  "yearly-goals": { times: [[9, 5]] },
  "media-charts": { times: [[9, 45]] },
  "weekly-digest": { times: [[18, 30]], days: [0] },
  "meal-plan": { times: [[9, 20]] },
  // CellarTracker: wine-cellar downloads the exports into KV; the other wine jobs read them.
  "wine-cellar": { times: [[8, 55]] },
  "wine-quarter": { times: [[9, 35]] },
  "wine-charts": { times: [[9, 40]] },
  "whisky-watch": { times: [[9, 10]], days: [6] },
  "wine-watch": { times: [[9, 25]], days: [6] },
};
