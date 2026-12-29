/* Family APIs — one cloud service hosting all three app APIs:
 *   /gather/*     -> Gather Family Calendar API
 *   /volleyball/* -> Volleyball Tracker API
 *   /bookedup/*   -> BookedUp API
 * Each sub-API is the exact same zero-dependency server that runs on the
 * home PC (copies synced by scripts/sync-from-apps.sh), with its own API
 * key and its own data file. One Render Starter service + one persistent
 * disk hosts all three (~$7/mo + $0.25/GB-mo) instead of three services.
 *
 * Env:
 *   PORT                 (Render sets this)
 *   DATA_DIR             durable dir for data files (Render disk mount,
 *                        default ./data for local runs)
 *   GATHER_API_KEY / VOLLEYBALL_API_KEY / BOOKEDUP_API_KEY
 *                        per-app keys (Render generates them; read them in
 *                        the Render dashboard under Environment)
 */
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const BUILD = "20261229.1";
const PORT = Number(process.env.PORT || 10000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

// Point each sub-API at its data file on the durable disk BEFORE requiring
// it (each reads its env at load). Explicit env vars win.
process.env.GATHER_DATA_FILE ||= path.join(DATA_DIR, "gather-data.json");
process.env.VOLLEYBALL_DATA_FILE ||= path.join(DATA_DIR, "volleyball-api-data.json");
process.env.BOOKEDUP_DATA_FILE ||= path.join(DATA_DIR, "bookedup-api-data.json");

const APPS = {
  gather: require("./gather/server.js"),
  volleyball: require("./volleyball/server.js"),
  bookedup: require("./bookedup/server.js"),
};

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, X-API-Key, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS" });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  if (p === "/health" || p === "/") {
    return sendJson(res, 200, { ok: true, service: "family-apis", build: BUILD,
      apps: Object.fromEntries(Object.entries(APPS).map(([name, app]) =>
        [name, { build: app.BUILD, health: "/" + name + "/health",
          docs: "/" + name + "/api/v1/docs", api: "/" + name + "/api/v1/" }])) });
  }
  const m = p.match(/^\/(gather|volleyball|bookedup)(\/.*)?$/);
  if (m) {
    // Strip the mount prefix; sub-APIs see their normal /health, /api/v1/...
    req.url = (m[2] || "/") + url.search;
    return APPS[m[1]].server.emit("request", req, res);
  }
  sendJson(res, 404, { error: "not found — use /gather/, /volleyball/, or /bookedup/" });
});
if (require.main === module)
  server.listen(PORT, () => console.log("Family APIs build " + BUILD + " on :" + PORT +
    "  /gather /volleyball /bookedup  data: " + DATA_DIR));
module.exports = { server, BUILD };
