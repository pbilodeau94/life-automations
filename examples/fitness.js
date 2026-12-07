// A training plan in Notion that runs itself: a weekly template fills next week, every session
// becomes a Todoist task, a Strava upload ticks the session off, and Hevy routines progress.
// Notion database "Training": Name (title), Date (date), Status (select: Planned, Done, Skipped),
// Type (select: Ride, Run, Lift), Minutes (number), Todoist ID (text).
export default {
  timezone: "America/New_York",
  jobs: [
    { name: "plan-week", recipe: "template-planner", at: "18:00", days: ["sun"],
      options: {
        database: "env:TRAINING_DB", defaults: { Status: "Planned" },
        week: [
          { day: "mon", time: "17:00", title: "Lower body", properties: { Type: "Lift", Minutes: 50 } },
          { day: "tue", time: "06:30", title: "Easy ride", properties: { Type: "Ride", Minutes: 45 } },
          { day: "thu", time: "12:00", title: "Upper body", properties: { Type: "Lift", Minutes: 50 } },
          { day: "sat", time: "09:00", title: "Long run", properties: { Type: "Run", Minutes: 75 } },
        ],
      } },
    { name: "training-tasks", recipe: "notion-todoist", every: "15m",
      options: { database: "env:TRAINING_DB", project: "Training", prefix: "Type", statuses: { open: ["Planned"], done: "Done", skipped: "Skipped" } } },
    { name: "strava", recipe: "activity-checkoff", every: "1h",
      options: { database: "env:TRAINING_DB", sports: { Ride: ["Ride", "VirtualRide"], Run: ["Run", "TrailRun"], Lift: ["WeightTraining"] } } },
    { name: "lift-progression", recipe: "hevy-progression", every: "1h", enabled: false,
      options: { groups: { "Lower body": ["env:HEVY_LOWER"], "Upper body": ["env:HEVY_UPPER"] }, unit: "lb", neverProgress: "lateral raise|pull[- ]?up" } },
  ],
};
