// A tiny stand-in for a Cloudflare KV namespace, kept in one JSON file, so the jobs can
// run outside Cloudflare (cron, launchd, a Claude scheduled task, any server).
// Same calls the jobs use: get(key, "json"?), put(key, value, {expirationTtl}?), delete(key).
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export class FileKV {
  constructor(path) {
    this.path = path;
    this.data = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  }
  _live(key) {
    const e = this.data[key];
    if (!e) return null;
    if (e.exp && e.exp < Date.now()) { delete this.data[key]; return null; }
    return e;
  }
  async get(key, type) {
    const e = this._live(key);
    if (!e) return null;
    return type === "json" ? JSON.parse(e.v) : e.v;
  }
  async put(key, value, opts = {}) {
    this.data[key] = { v: String(value), ...(opts.expirationTtl ? { exp: Date.now() + opts.expirationTtl * 1000 } : {}) };
    this._save();
  }
  async delete(key) { delete this.data[key]; this._save(); }
  _save() {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = this.path + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

/** Reads KEY=value lines from a .env file into process.env (existing values win). */
export function loadDotEnv(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}
