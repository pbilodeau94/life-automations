// Cloudflare Workers entry. wrangler.toml points here; one cron ("*/5 * * * *") drives
// every job, and each job's own schedule lives in config.js.
import config from "../config.js";
import { prepare, tick, fetchHandler } from "../src/core/engine.js";

const jobs = prepare(config);

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env, jobs, new Date(event.scheduledTime || Date.now())));
  },
  async fetch(request, env, ctx) {
    return fetchHandler(request, env, jobs, ctx);
  },
};
