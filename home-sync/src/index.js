// Cloudflare entry point. The jobs, schedule and routes live in app.js, which the
// Node runner (runner/run.js) also uses to run the same jobs as a scheduled task.
import app from "./app.js";
export default app;
