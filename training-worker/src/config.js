// Your settings for the training worker. None of these are secrets, but they are
// yours, so this is the only file you should need to edit. Tokens go in Cloudflare
// with `wrangler secret put` (see the README), never here.

// ---------- features ----------
// Turn on what you want. The Notion to Todoist sync is the core and always runs.
export const FEATURES = {
  intervals: true,    // rides become planned workouts on Intervals.icu; its activities and wellness are read
  strava: true,       // Strava webhook checks sessions off the moment you upload
  planner: true,      // Sunday planner adds next week's sessions from WEEK below
  progression: true,  // Hevy double progression after each logged lift
  hevyCheckoff: true, // Hevy workouts mark lift sessions Done
};

// IANA time zone for "today", session times and the planner.
export const TZ = "America/New_York";

// Notion "Training Schedule" database id: the 32-character hex string in its URL.
// Share the database with your Notion integration (... menu > Connections).
export const NOTION_DB = "REPLACE_WITH_TRAINING_SCHEDULE_DATABASE_ID";

// Todoist project id for workout tasks: open the project in the Todoist web app,
// the id is the last part of the URL (todoist.com/app/project/<name>-<id>).
export const TODOIST_PROJECT = "REPLACE_WITH_TODOIST_PROJECT_ID";

// Rows dated this many days back are still synced (late check-offs, moves).
export const LOOKBACK_DAYS = 3;

// Optional links added to task descriptions. Leave "" to skip.
export const PROGRAM_LINK = "";   // e.g. "[My program](https://www.notion.so/...)"
export const RIDE_LOG_LINK = "";  // e.g. "https://www.notion.so/..." (a page you log rides in)
export const RIDE_APP = "";       // e.g. "Zwift" or "TrainerDay": adds "Ride it in <app>"

// Hevy routines per Workout (the Notion "Workout" select). Each lift Workout can have a
// gym and a home version; progression updates both. Routine ids are the last part of
// the routine's share link (hevy.com/routine/<id>). Leave home as "" if you have none.
export const HEVY_ROUTINES = {
  Lower: { gym: "REPLACE_WITH_HEVY_ROUTINE_ID", home: "" },
  "Upper A": { gym: "REPLACE_WITH_HEVY_ROUTINE_ID", home: "" },
  "Upper B": { gym: "REPLACE_WITH_HEVY_ROUTINE_ID", home: "" },
};

// ---------- double progression ----------
// When every working set reaches the top of the routine's rep range, the load goes up:
// a dumbbell pair by PAIR_STEP_LB (combined), anything else by STEP_LB.
export const STEP_LB = 5;
export const PAIR_STEP_LB = 10;
// Heaviest dumbbell you own at home (each). Home routines never go above it.
export const HOME_DUMBBELL_MAX_LB = 50;
// Exercises that never get more load (e.g. to protect an injury), matched on the
// Hevy exercise title. Example: /overhead|lateral raise/i. null = none.
export const NEVER_PROGRESS = null;

// ---------- weekly planner ----------
// Cron strings must match wrangler.toml exactly (they are in UTC).
export const PLAN_CRON = "0 22 * * SUN";     // Sunday evening: add next week's sessions
export const PROGRESS_CRON = "5,35 * * * *"; // Hevy progression after a logged lift

// Ride structures, written to the Notion Notes and the Intervals.icu event description
// in Intervals' workout text format (% of FTP).
export const RIDE_STEPS = {
  z1: "Warmup\n- 5m ramp 40-50%\n\nMain set\n- 30m 50-55%\n\nCooldown\n- 5m 45%",
  easy60: "Warmup\n- 10m ramp 50-65%\n\nMain set\n- 45m 65-70%\n\nCooldown\n- 5m 55%",
  tempo: "Warmup\n- 10m ramp 50-70%\n\nMain set 3x\n- 8m 80-85%\n- 4m 60%\n\nCooldown\n- 6m 55%",
  tempoEasy: "Warmup\n- 10m ramp 50-65%\n\nMain set\n- 37m 65-70%\n\nCooldown\n- 5m 55%",
  long75: "Warmup\n- 10m ramp 50-65%\n\nMain set\n- 60m 65-70%\n\nCooldown\n- 5m 55%",
};

// Your default week. day: 0 = Monday. time: local wall time. A session marked tempo: true
// is swapped for EASY_SWAP when recovery looks poor (see below).
export const WEEK = [
  { day: 0, time: "17:00", session: "Lower", type: "Lift", workout: "Lower", minutes: 60, location: "Gym" },
  { day: 1, time: "06:30", session: "Z1 spin", type: "Ride", workout: "Z1 spin", minutes: 40, location: "Indoor trainer", notes: RIDE_STEPS.z1 },
  { day: 2, time: "18:00", session: "Easy aerobic 60", type: "Ride", workout: "Easy ride", minutes: 60, location: "Indoor trainer", notes: RIDE_STEPS.easy60 },
  { day: 3, time: "12:00", session: "Upper A", type: "Lift", workout: "Upper A", minutes: 60, location: "Gym" },
  { day: 4, time: "16:00", session: "Tempo 3x8", type: "Ride", workout: "Tempo", minutes: 52, location: "Indoor trainer", notes: RIDE_STEPS.tempo, tempo: true },
  { day: 5, time: "09:00", session: "Long easy 75", type: "Ride", workout: "Long easy ride", minutes: 75, location: "Indoor trainer", notes: RIDE_STEPS.long75 },
  { day: 6, time: "10:00", session: "Upper B", type: "Lift", workout: "Upper B", minutes: 60, location: "Gym" },
];
export const EASY_SWAP = { session: "Easy aerobic 52", workout: "Easy ride", steps: RIDE_STEPS.tempoEasy };

// Recovery check before planning (Intervals.icu wellness): swap the tempo session when
// form (fitness minus fatigue, as % of fitness) is below FORM_FLOOR_PCT, or when the
// 3-day average resting HR is RHR_RISE_BPM or more above the 28 days before.
export const FORM_FLOOR_PCT = -30;
export const RHR_RISE_BPM = 5;
