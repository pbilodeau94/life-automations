// Books and movies: feeds fill the databases, a page keeps yearly counts, and a dashboard
// you embed in Notion charts them.
// Letterboxd: https://letterboxd.com/<you>/rss/  Goodreads: shelf RSS link at the bottom of a shelf page.
export default {
  timezone: "Europe/London",
  jobs: [
    { name: "movies", recipe: "rss-to-notion", at: "07:00",
      options: { feed: "https://letterboxd.com/${LETTERBOXD_USER}/rss/", database: "env:MOVIES_DB", only: "letterboxd-(watch|review)-", cover: true,
        map: { Name: "letterboxd:filmTitle", Year: "letterboxd:filmYear", Rating: "letterboxd:memberRating", Watched: "letterboxd:watchedDate", Link: "link" } } },
    { name: "books", recipe: "rss-to-notion", at: "07:05",
      options: { feed: "${GOODREADS_READ_SHELF_RSS}", database: "env:BOOKS_DB", map: { Name: "title", Author: "author_name", Finished: "user_read_at", Link: "link" } } },
    { name: "year-counts", recipe: "progress", at: "07:30",
      options: { page: "env:GOALS_PAGE", counters: [
        { label: "Books read", database: "env:BOOKS_DB", goal: 30, filter: { property: "Finished", date: { on_or_after: "{yearStart}" } } },
        { label: "Movies watched", database: "env:MOVIES_DB", filter: { property: "Watched", date: { on_or_after: "{yearStart}" } } },
      ] } },
    { name: "media-dashboard", recipe: "stats", at: "07:40",
      options: { gist: "env:DASHBOARD_GIST", title: "Books and movies", charts: [
        { name: "Books per month", database: "env:BOOKS_DB", by: "month", date: "Finished" },
        { name: "Movies by rating", database: "env:MOVIES_DB", by: "Rating" },
      ] } },
  ],
};
