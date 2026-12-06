// What each feature does and what it needs. Used by `npm run setup` and `npm run check`.
// notion: keys of NOTION in config.js; secrets: Worker secrets / .env entries; config: other settings.
export const FEATURE_INFO = {
  "evening-interview": { group: "Journal", what: "Apple Watch evening questions written to your Notion journal, plus an Inbox for notes", notion: ["JOURNAL_DB", "INBOX_DB"], secrets: ["INTERVIEW_TOKEN"], config: ["INTERVIEW_QUESTIONS"], http: true },
  "journal-autotitle": { group: "Journal", what: "Name untitled daily journal entries after their date", notion: ["JOURNAL_DB"] },
  "weekly-digest": { group: "Journal", what: "Sunday 'Week in review' page: wines, books, films, the week ahead", notion: ["JOURNAL_DB"], optional: ["WINE_LOG_DB", "TASTINGS_DB", "READING_DB", "MOVIES_DB", "CALENDAR_DB"] },
  "yearly-goals": { group: "Goals", what: "Progress bars and live counts on a Yearly Goals page", notion: ["GOALS_PAGE", "READING_DB", "MOVIES_DB", "TRAVEL_DB", "BUY_DB"], config: ["GOAL_SECTIONS", "BOOK_GOAL"] },
  "letterboxd": { group: "Books and movies", what: "Letterboxd diary, films and watchlist mirrored into a Movies database", notion: ["MOVIES_DB"], config: ["LETTERBOXD_USER"] },
  "media-charts": { group: "Books and movies", what: "Books and movies dashboard data (gist) for the Notion embed", notion: ["READING_DB", "MOVIES_DB"], secrets: ["GITHUB_GIST_TOKEN"], config: ["GISTS.MEDIA"] },
  "wine-cellar": { group: "Wine and whisky", what: "CellarTracker cellar, wishlist, log and purchases mirrored into Notion", notion: ["WINE_PAGE", "WINE_CELLAR_DB", "WINE_WISHLIST_DB", "WINE_LOG_DB", "WINE_PURCHASES_DB"], secrets: ["CT_USERNAME", "CT_PASSWORD"] },
  "wine-quarter": { group: "Wine and whisky", what: "Quarterly wine report page", needs: ["wine-cellar"], notion: ["WINE_PAGE", "WINE_LOG_DB"], secrets: ["TODOIST_TOKEN"] },
  "wine-charts": { group: "Wine and whisky", what: "Wine cellar dashboard data (gist) for the Notion embed", needs: ["wine-cellar"], secrets: ["GITHUB_GIST_TOKEN"], config: ["GISTS.WINE"] },
  "wine-watch": { group: "Wine and whisky", what: "Weekly scan of your shops for wishlist wines", needs: ["wine-cellar"], notion: ["WINE_FINDS_DB"], secrets: ["TODOIST_TOKEN"], config: ["SHOPS"] },
  "whisky-watch": { group: "Wine and whisky", what: "Weekly scan of your shops for well-rated, fairly priced whisky", notion: ["WHISKY_FINDS_DB"], secrets: ["TODOIST_TOKEN"], config: ["SHOPS", "WHISKY"] },
  "meal-plan": { group: "Home", what: "Seven dinner rows for the week, marking who is out from calendar and trips", notion: ["MEAL_DB", "CALENDAR_DB", "TRAVEL_DB", "RESTAURANTS_DB"], config: ["HOUSEHOLD", "HOME_AIRPORT", "HOME_CITY_WORDS", "WORK_WORDS"] },
  "trip-dining": { group: "Home", what: "Dining shortlist on each upcoming trip page", notion: ["TRAVEL_DB", "RESTAURANTS_DB"] },
  "pantry-categorizer": { group: "Home", what: "Fill blank categories on pantry and shopping rows", notion: ["PANTRY_DB", "SHOPPING_DB"] },
  "shopping": { group: "Home", what: "Shopping list synced both ways with a Todoist project, with pantry restock", notion: ["SHOPPING_DB", "PANTRY_DB"], secrets: ["TODOIST_TOKEN"], config: ["SHOPPING_PROJECT"] },
};
