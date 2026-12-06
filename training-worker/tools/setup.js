#!/usr/bin/env node
// Pick your features and see what they need.
//   npm run setup    asks which features you want, saves them in src/config.js, then checks
//   npm run check    only the check
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = join(root, "src/config.js");
const loadConfig = () => import(pathToFileURL(configPath).href + "?t=" + Date.now());
const placeholder = (v) => typeof v !== "string" || !v || v.startsWith("REPLACE_WITH");
const INFO = {
  intervals: { what: "Rides as planned workouts on Intervals.icu (and recovery checks for the planner)", secrets: ["INTERVALS_API_KEY"] },
  strava: { what: "Strava webhook: sessions checked off the moment you upload", secrets: ["STRAVA_CLIENT_SECRET"], vars: ["STRAVA_CLIENT_ID"] },
  planner: { what: "Sunday planner: next week's sessions from your default week", config: ["WEEK", "RIDE_STEPS", "EASY_SWAP"] },
  progression: { what: "Hevy double progression after each logged lift", secrets: ["HEVY_API_KEY"], config: ["HEVY_ROUTINES", "STEP_LB", "HOME_DUMBBELL_MAX_LB", "NEVER_PROGRESS"] },
  hevyCheckoff: { what: "Hevy workouts mark lift sessions Done", secrets: ["HEVY_API_KEY"], config: ["HEVY_ROUTINES"] },
};

async function pick() {
  const cfg = await loadConfig();
  const rl = createInterface({ input: process.stdin, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (q) => { process.stdout.write(q); const r = await lines.next(); if (!process.stdin.isTTY) process.stdout.write("\n"); return r.done ? "" : r.value; };
  console.log("The Notion to Todoist sync always runs. Pick the rest (Enter keeps the current choice).\n");
  let src = readFileSync(configPath, "utf8");
  for (const [name, info] of Object.entries(INFO)) {
    const cur = cfg.FEATURES[name] !== false;
    const a = (await ask(`  [${cur ? "x" : " "}] ${name}: ${info.what}? ${cur ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
    src = src.replace(new RegExp(`(\\b${name}:\\s*)(true|false)`), `$1${a ? a.startsWith("y") : cur}`);
  }
  rl.close();
  writeFileSync(configPath, src);
  console.log("\nSaved in src/config.js.\n");
}

async function check() {
  const cfg = await loadConfig();
  const on = Object.keys(INFO).filter((n) => cfg.FEATURES[n] !== false);
  const envText = existsSync(join(root, ".env")) ? readFileSync(join(root, ".env"), "utf8") : "";
  const has = (s) => !!process.env[s] || new RegExp(`^\\s*(export\\s+)?${s}=.+`, "m").test(envText);
  const secrets = new Set(["NOTION_TOKEN", "TODOIST_TOKEN", "SETUP_KEY"]), config = new Set(["TZ", "NOTION_DB", "TODOIST_PROJECT"]), vars = new Set();
  for (const n of on) { for (const s of INFO[n].secrets || []) secrets.add(s); for (const c of INFO[n].config || []) config.add(c); for (const v of INFO[n].vars || []) vars.add(v); }
  console.log(`Features on: sync, ${on.join(", ") || "nothing else"}\n`);
  let missing = 0;
  console.log("src/config.js:");
  for (const c of config) {
    let bad = false;
    if (["NOTION_DB", "TODOIST_PROJECT"].includes(c)) bad = placeholder(cfg[c]);
    if (c === "HEVY_ROUTINES") bad = Object.values(cfg.HEVY_ROUTINES).some((r) => placeholder(r.gym));
    if (bad) missing++;
    console.log(`  ${bad ? "MISSING" : "ok     "} ${c}`);
  }
  if (vars.size) console.log(`\nwrangler.toml [vars] (or .env for a scheduled task): ${[...vars].join(", ")}`);
  console.log("\nSecrets (Cloudflare: npx wrangler secret put NAME; scheduled task: NAME=... in .env):");
  for (const s of secrets) console.log(`  ${has(s) ? "in env " : "       "} ${s}`);
  if (on.includes("strava")) console.log("\nNOTE: the Strava webhook needs a public URL: deploy to Cloudflare, or `npm run serve` behind a tunnel. As a plain scheduled task, turn strava off; Intervals.icu and Hevy still check sessions off on each sync.");
  return missing;
}

if (process.argv[2] !== "check") await pick();
const missing = await check();
process.exitCode = process.argv[2] === "check" && missing ? 1 : 0;
