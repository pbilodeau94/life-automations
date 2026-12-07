// Every recipe a job can use. To add your own, write a module with
// run(ctx, options) and/or handle(request, ctx, options) and list it here.
import * as notionTodoist from "./notion-todoist.js";
import * as templatePlanner from "./template-planner.js";
import * as activityCheckoff from "./activity-checkoff.js";
import * as rssToNotion from "./rss-to-notion.js";
import * as csvToNotion from "./csv-to-notion.js";
import * as autoTitle from "./auto-title.js";
import * as autoCategorize from "./auto-categorize.js";
import * as capture from "./capture.js";
import * as digest from "./digest.js";
import * as progress from "./progress.js";
import * as stats from "./stats.js";
import * as hevyProgression from "../extras/hevy-progression.js";

export const RECIPES = {
  "notion-todoist": notionTodoist,
  "template-planner": templatePlanner,
  "activity-checkoff": activityCheckoff,
  "rss-to-notion": rssToNotion,
  "csv-to-notion": csvToNotion,
  "auto-title": autoTitle,
  "auto-categorize": autoCategorize,
  capture,
  digest,
  progress,
  stats,
  "hevy-progression": hevyProgression,
};
