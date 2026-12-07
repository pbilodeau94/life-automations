// A journal you can talk to: a phone or watch Shortcut posts your answers, untitled pages get
// a date title, and Sunday builds a week-in-review page.
// Notion "Journal": Name (title), Date (date), Type (select: Daily, Review), Mood (select).
// Optional "Inbox": Name (title), Date (date), Question (text), Answer (text).
export default {
  timezone: "America/Los_Angeles",
  jobs: [
    { name: "journal", recipe: "capture",
      options: {
        database: "env:JOURNAL_DB", filter: { property: "Type", value: "Daily" },
        sections: [{ field: "happened", heading: "What happened today" }, { field: "grateful", heading: "Grateful for" }],
        fields: [{ field: "mood", property: "Mood" }],
        questions: ["What drained you today?", "What would make tomorrow great?", "Who did you enjoy talking to?"],
        inbox: { database: "env:INBOX_DB" },
      } },
    { name: "journal-titles", recipe: "auto-title", at: "23:00", options: { database: "env:JOURNAL_DB", filter: { property: "Type", select: { equals: "Daily" } } } },
    { name: "week-review", recipe: "digest", at: "19:00", days: ["sun"],
      options: { database: "env:JOURNAL_DB", extra: { Type: "Review" }, sections: [
        { heading: "Journal", database: "env:JOURNAL_DB", filter: { property: "Type", select: { equals: "Daily" } }, details: ["Mood"] },
        { heading: "Finished tasks", database: "env:PLAN_DB", filter: { property: "Status", select: { equals: "Done" } } },
      ] } },
  ],
};
