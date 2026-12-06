#!/usr/bin/env node
// Pick your features and see what they need.
//   npm run setup    asks which features you want, saves them in src/config.js, then checks
//   npm run check    only the check: which Notion ids, secrets and settings are still missing
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { FEATURE_INFO } from "../src/features.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = join(root, "src/config.js");
const loadConfig = () => import(pathToFileURL(configPath).href + "?t=" + Date.now());
const placeholder = (v) => typeof v !== "string" || !v || v.startsWith("REPLACE_WITH");

async function pick() {
  const cfg = await loadConfig();
  const rl = createInterface({ input: process.stdin, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (q) => { process.stdout.write(q); const r = await lines.next(); if (!process.stdin.isTTY) process.stdout.write("\n"); return r.done ? "" : r.value; };
  console.log("Pick the features you want. Enter keeps the current choice.\n");
  const chosen = {};
  let group = "";
  for (const [name, info] of Object.entries(FEATURE_INFO)) {
    if (info.group !== group) { group = info.group; console.log(`\n${group}`); }
    const cur = cfg.FEATURES[name] !== false;
    const a = (await ask(`  [${cur ? "x" : " "}] ${name}: ${info.what}? ${cur ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
    chosen[name] = a ? a.startsWith("y") : cur;
  }
  rl.close();
  let src = readFileSync(configPath, "utf8");
  for (const [name, on] of Object.entries(chosen)) src = src.replace(new RegExp(`("${name}":\\s*)(true|false)`), `$1${on}`);
  writeFileSync(configPath, src);
  console.log(`\nSaved ${Object.values(chosen).filter(Boolean).length} features in src/config.js.\n`);
}

async function check() {
  const cfg = await loadConfig();
  const on = Object.keys(FEATURE_INFO).filter((n) => cfg.FEATURES[n] !== false);
  const envFile = join(root, ".env");
  const envText = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
  const hasSecret = (s) => !!process.env[s] || new RegExp(`^\\s*(export\\s+)?${s}=.+`, "m").test(envText);
  const notion = new Map(), secrets = new Set(["NOTION_TOKEN", "SETUP_KEY"]), settings = new Map(), warn = [];
  for (const n of on) {
    const i = FEATURE_INFO[n];
    for (const k of i.notion || []) (notion.get(k) || notion.set(k, []).get(k)).push(n);
    for (const s of i.secrets || []) secrets.add(s);
    for (const c of i.config || []) (settings.get(c) || settings.set(c, []).get(c)).push(n);
    for (const d of i.needs || []) if (!on.includes(d)) warn.push(`${n} reads data that ${d} downloads; turn ${d} on too.`);
    if (i.http) warn.push(`${n} needs a URL your phone can reach: deploy to Cloudflare, or run \`npm run serve\` behind a tunnel or reverse proxy.`);
  }
  console.log(`Features on (${on.length}): ${on.join(", ") || "none"}\n`);
  const missing = [...notion].filter(([k]) => placeholder(cfg.NOTION[k]));
  console.log("Notion ids in src/config.js (NOTION):");
  for (const [k, users] of notion) console.log(`  ${placeholder(cfg.NOTION[k]) ? "MISSING" : "ok     "} ${k}  (${users.join(", ")})`);
  if (cfg.LETTERBOXD_USER && on.includes("letterboxd") && placeholder(cfg.LETTERBOXD_USER)) warn.push("Set LETTERBOXD_USER in src/config.js.");
  for (const g of ["MEDIA", "WINE"]) if (settings.has(`GISTS.${g}`) && placeholder(cfg.GISTS[g])) warn.push(`Set GISTS.${g} in src/config.js (a gist with a data.json file).`);
  console.log("\nSecrets (Cloudflare: npx wrangler secret put NAME; scheduled task: a line NAME=... in .env):");
  for (const s of secrets) console.log(`  ${hasSecret(s) ? "in env " : "       "} ${s}`);
  console.log("\nSettings in src/config.js to look over:");
  for (const [c, users] of settings) if (!c.startsWith("GISTS.")) console.log(`  ${c}  (${users.join(", ")})`);
  if (warn.length) console.log("\n" + warn.map((w) => "NOTE: " + w).join("\n"));
  console.log(`\nShare each Notion database and page above with your integration (... menu > Connections).`);
  return missing.length;
}

if (process.argv[2] !== "check") await pick();
const missing = await check();
process.exitCode = process.argv[2] === "check" && missing ? 1 : 0;
