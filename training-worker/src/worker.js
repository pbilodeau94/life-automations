// Cloudflare entry point. Everything lives in app.js, which the Node runner
// (runner/run.js) also uses to run the same sync, planner and progression as a scheduled task.
import app from "./app.js";
export default app;
