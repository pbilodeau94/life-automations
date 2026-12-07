// Your automations. Each job uses one recipe (see README) with your own options.
// Turn a job on with enabled: true. New jobs run in PREVIEW: they read everything and log
// what they would write, but write nothing. When the log looks right, add live: true
// (or list the job in the LIVE_JOBS variable).
//
// Ids: put Notion database ids in your secrets/.env and refer to them as "env:NAME", so this
// file holds no personal ids and can be shared. "${NAME}" works inside longer strings.
// Times are local to `timezone`; a job runs at its "at" times or "every" 15m / 1h.
// More complete setups are in examples/.
export default {
  timezone: "America/New_York",
  jobs: [
    {
      name: "tasks", recipe: "notion-todoist", every: "15m", enabled: false,
      options: { database: "env:PLAN_DB", project: "Plan", props: { title: "Name", date: "Date", status: "Status", taskId: "Todoist ID" } },
    },
    {
      name: "journal-titles", recipe: "auto-title", at: "21:30", enabled: false,
      options: { database: "env:JOURNAL_DB" },
    },
    {
      name: "reading-feed", recipe: "rss-to-notion", at: "07:00", enabled: false,
      options: { feed: "${READING_FEED_URL}", database: "env:READING_DB", map: { Name: "title", Link: "link", Finished: "date" } },
    },
    {
      name: "weekly-review", recipe: "digest", at: "18:00", days: ["sun"], enabled: false,
      options: {
        database: "env:JOURNAL_DB", title: "Week of {date}",
        sections: [
          { heading: "Done", database: "env:PLAN_DB", filter: { property: "Status", select: { equals: "Done" } } },
          { heading: "Coming up", database: "env:PLAN_DB", range: "next" },
        ],
      },
    },
  ],
};
