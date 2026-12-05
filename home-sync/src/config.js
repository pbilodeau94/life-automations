// Your settings. None of these are secrets (Notion database ids, names, times),
// but they are yours, so this file is the only one you should need to edit.
// Secrets (tokens) go in Cloudflare with `wrangler secret put`, never here.
//
// A Notion database id is the 32-character hex string in the database's URL:
// https://www.notion.so/yourname/0123456789abcdef0123456789abcdef?v=...
// Share every database below with your Notion integration (... menu > Connections).

// IANA time zone used for "today", job times and journal dates.
export const TZ = "America/New_York";

export const NOTION = {
  JOURNAL_DB: "REPLACE_WITH_JOURNAL_DATABASE_ID",           // evening-interview, journal-autotitle
  INBOX_DB: "REPLACE_WITH_INBOX_DATABASE_ID",               // evening-interview (notes for your assistant)
  SHOPPING_DB: "REPLACE_WITH_SHOPPING_LIST_DATABASE_ID",    // shopping, pantry-categorizer
  PANTRY_DB: "REPLACE_WITH_PANTRY_DATABASE_ID",             // shopping (restock), pantry-categorizer
  MOVIES_DB: "REPLACE_WITH_MOVIES_DATABASE_ID",             // letterboxd
  TRAVEL_DB: "REPLACE_WITH_TRAVEL_DATABASE_ID",             // trip-dining
  RESTAURANTS_DB: "REPLACE_WITH_RESTAURANTS_DATABASE_ID",   // trip-dining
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
};
