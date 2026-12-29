/* Volleyball Tracker API — zero-dependency Node REST server.
 * Same record shapes as the app's local store (volleyball-data.json /
 * server/localStore.ts) so a device can push/pull whole-store sync, and
 * Muse / any client can read/write teams, players, matches, sets,
 * lineups, libero assignments/logs, and player set stats.
 *
 * Auth: one API key. Source of truth, in order:
 *   1. VOLLEYBALL_API_KEY env var — only its SHA-256 hash is kept.
 *   2. Stored hash in the data file; on first run a key is generated and
 *      the plaintext written ONCE to volleyball-api-key.txt (mode 600)
 *      next to the data file. Read it there, then delete it if you like.
 * Rotate: POST /api/v1/auth/rotate (auth required) returns the new key
 * once; the old key stops working immediately. With VOLLEYBALL_API_KEY
 * set, rotation is refused — change the env var instead.
 * Data: JSON file (VOLLEYBALL_DATA_FILE, default ./volleyball-api-data.json),
 * atomic writes. Default port 8788 (Gather is 8787, BookedUp is 8789).
 */
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const BUILD = "20261229.1";
const PORT = Number(process.env.PORT || 8788);
const DATA_FILE = process.env.VOLLEYBALL_DATA_FILE || path.join(__dirname, "volleyball-api-data.json");
const KEY_FILE = process.env.VOLLEYBALL_KEY_FILE || path.join(path.dirname(DATA_FILE), "volleyball-api-key.txt");
const MAX_BODY = 8 * 1024 * 1024;

const COLLECTIONS = ["users", "teams", "players", "matches", "sets",
  "lineups", "liberoAssignments", "stats", "liberoLogs"];

function emptyStore() {
  return { version: 1, updatedAt: 0, apiKeyHash: null,
    nextIds: { users: 1, teams: 1, players: 1, matches: 1, sets: 1,
      lineups: 1, liberoAssignments: 1, stats: 1, liberoLogs: 1 },
    users: [], teams: [], players: [], matches: [], sets: [],
    lineups: [], liberoAssignments: [], stats: [], liberoLogs: [], meta: {} };
}
let store = emptyStore();
function load() {
  try {
    const p = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    const s = emptyStore();
    for (const k of Object.keys(s)) if (p[k] !== undefined) s[k] = p[k];
    s.nextIds = Object.assign(emptyStore().nextIds, p.nextIds || {});
    store = s;
  } catch (e) { if (e.code !== "ENOENT") console.error("data load:", e.message); }
}
function save() {
  store.updatedAt = Date.now();
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(store), { mode: 0o600 });
  fs.renameSync(tmp, DATA_FILE);
}
function alloc(t) { const id = store.nextIds[t] || 1; store.nextIds[t] = id + 1; return id; }
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
function newKey() { return "volleyball_" + crypto.randomBytes(24).toString("base64url"); }

load();
if (process.env.VOLLEYBALL_API_KEY) {
  store.apiKeyHash = sha256(process.env.VOLLEYBALL_API_KEY); save();
} else if (!store.apiKeyHash) {
  const key = newKey();
  store.apiKeyHash = sha256(key); save();
  fs.writeFileSync(KEY_FILE, key + "\n", { mode: 0o600 });
  console.log("Volleyball API key generated — read it once from: " + KEY_FILE);
}
function authed(req) {
  const h = req.headers["authorization"] || "";
  const key = h.startsWith("Bearer ") ? h.slice(7) : (req.headers["x-api-key"] || "");
  if (!key || !store.apiKeyHash) return false;
  const a = Buffer.from(sha256(key)), b = Buffer.from(store.apiKeyHash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
function need(body, field) {
  if (body[field] === undefined || body[field] === null || body[field] === "")
    throw new HttpError(400, "missing required field: " + field);
}
const iso = (v) => v == null ? null
  : (typeof v === "number" ? new Date(v).toISOString()
    : (isNaN(Date.parse(v)) ? v : new Date(v).toISOString()));
const intOr = (dflt) => (v) => v == null ? dflt : Number(v);

// Field whitelists mirror drizzle/schema.ts + server/localStore.ts rows.
const SPECS = {
  users: { fields: ["openId", "name", "email", "loginMethod", "role", "lastSignedIn"],
    required: ["openId"], defaults: { role: "user", loginMethod: "local" },
    coerce: { lastSignedIn: iso } },
  teams: { fields: ["name", "shortName", "accentColor", "primaryColor", "logoUrl"],
    required: ["name", "shortName"],
    defaults: { accentColor: "#ef8354", primaryColor: "#11243a" },
    sort: (a, b) => String(a.name).localeCompare(String(b.name)) },
  players: { fields: ["teamId", "name", "jerseyNumber", "position", "gradeLevel", "isLibero", "active"],
    required: ["teamId", "name", "jerseyNumber", "position"],
    defaults: { gradeLevel: "7th", isLibero: 0, active: 1 },
    coerce: { teamId: Number, jerseyNumber: Number, isLibero: intOr(0), active: intOr(1) },
    fk: { teamId: "teams" },
    sort: (a, b) => a.teamId - b.teamId || a.jerseyNumber - b.jerseyNumber },
  matches: { fields: ["homeTeamId", "awayTeamId", "matchDate", "bestOf", "status", "site",
      "timeStr", "officials", "busDeparture", "scorebook", "clock", "liberoTracker",
      "concessions", "admissions", "notes", "isLocked"],
    required: ["homeTeamId", "awayTeamId", "matchDate"],
    defaults: { bestOf: "5", status: "upcoming", site: "H", timeStr: "4:30 PM", isLocked: 0 },
    coerce: { homeTeamId: Number, awayTeamId: Number, matchDate: iso, isLocked: intOr(0) },
    fk: { homeTeamId: "teams", awayTeamId: "teams" },
    sort: (a, b) => String(a.matchDate).localeCompare(String(b.matchDate)) },
  sets: { fields: ["matchId", "setNumber", "homeScore", "awayScore", "homeRotation",
      "awayRotation", "homeLiberoIn", "awayLiberoIn", "status", "winnerTeamId",
      "startedAt", "completedAt"],
    required: ["matchId", "setNumber"],
    defaults: { homeScore: 0, awayScore: 0, homeRotation: 1, awayRotation: 1,
      homeLiberoIn: 0, awayLiberoIn: 0, status: "upcoming" },
    coerce: { matchId: Number, setNumber: Number, homeScore: intOr(0), awayScore: intOr(0),
      homeRotation: intOr(1), awayRotation: intOr(1), homeLiberoIn: intOr(0),
      awayLiberoIn: intOr(0), winnerTeamId: (v) => v == null ? null : Number(v),
      startedAt: iso, completedAt: iso },
    fk: { matchId: "matches" },
    sort: (a, b) => a.matchId - b.matchId || a.setNumber - b.setNumber },
  lineups: { fields: ["setId", "teamId", "rotationPosition", "playerId"],
    required: ["setId", "teamId", "rotationPosition", "playerId"],
    coerce: { setId: Number, teamId: Number, rotationPosition: Number, playerId: Number },
    fk: { setId: "sets", teamId: "teams", playerId: "players" },
    sort: (a, b) => a.setId - b.setId || a.teamId - b.teamId || a.rotationPosition - b.rotationPosition },
  liberoAssignments: { fields: ["setId", "teamId", "liberoPlayerId", "slot"],
    required: ["setId", "teamId", "liberoPlayerId"], defaults: { slot: 1 },
    coerce: { setId: Number, teamId: Number, liberoPlayerId: Number, slot: intOr(1) },
    fk: { setId: "sets", teamId: "teams", liberoPlayerId: "players" } },
  stats: { fields: ["setId", "teamId", "playerId", "kills", "digs", "aces",
      "serviceErrors", "attackAttempts", "attackErrors", "blocks", "assists"],
    required: ["setId", "teamId", "playerId"],
    defaults: { kills: 0, digs: 0, aces: 0, serviceErrors: 0,
      attackAttempts: 0, attackErrors: 0, blocks: 0, assists: 0 },
    coerce: { setId: Number, teamId: Number, playerId: Number, kills: intOr(0),
      digs: intOr(0), aces: intOr(0), serviceErrors: intOr(0),
      attackAttempts: intOr(0), attackErrors: intOr(0), blocks: intOr(0), assists: intOr(0) },
    fk: { setId: "sets", teamId: "teams", playerId: "players" } },
  liberoLogs: { fields: ["setId", "teamId", "liberoPlayerId", "replacedPlayerId",
      "rotationPosition", "currentRotation", "action"],
    required: ["setId", "teamId", "liberoPlayerId", "replacedPlayerId", "rotationPosition", "action"],
    defaults: { currentRotation: 1 },
    coerce: { setId: Number, teamId: Number, liberoPlayerId: Number,
      replacedPlayerId: Number, rotationPosition: Number, currentRotation: intOr(1) },
    fk: { setId: "sets", teamId: "teams", liberoPlayerId: "players", replacedPlayerId: "players" } },
};
// URL resource name -> collection (sets/stats get friendlier aliases too)
const RES = { users: "users", teams: "teams", players: "players", matches: "matches",
  sets: "sets", "match-sets": "sets", lineups: "lineups",
  "libero-assignments": "liberoAssignments", liberoAssignments: "liberoAssignments",
  stats: "stats", "player-stats": "stats",
  "libero-logs": "liberoLogs", liberoLogs: "liberoLogs" };

function checkFk(coll, row) {
  const fk = SPECS[coll].fk || {};
  for (const [field, target] of Object.entries(fk)) {
    if (row[field] != null && !store[target].some((r) => r.id === Number(row[field])))
      throw new HttpError(400, field + " " + row[field] + " not found in " + target);
  }
}
function crud(coll) {
  const spec = SPECS[coll];
  const out = (r) => ({ ...r });
  return {
    list: () => [...store[coll]].sort(spec.sort || ((a, b) => a.id - b.id)).map(out),
    create(body) {
      (spec.required || []).forEach((f) => need(body, f));
      const now = new Date().toISOString();
      const row = { id: alloc(coll), createdAt: now, updatedAt: now };
      for (const f of spec.fields)
        row[f] = spec.coerce && spec.coerce[f] ? spec.coerce[f](body[f])
          : (body[f] ?? (spec.defaults || {})[f] ?? null);
      checkFk(coll, row);
      store[coll].push(row); save();
      return out(row);
    },
    update(id, body) {
      const row = store[coll].find((r) => r.id === id);
      if (!row) throw new HttpError(404, "not found");
      const next = { ...row };
      for (const f of spec.fields) if (body[f] !== undefined)
        next[f] = spec.coerce && spec.coerce[f] ? spec.coerce[f](body[f]) : body[f];
      checkFk(coll, next);
      Object.assign(row, next, { updatedAt: new Date().toISOString() });
      save(); return out(row);
    },
    remove(id) {
      const before = store[coll].length;
      store[coll] = store[coll].filter((r) => r.id !== id);
      if (store[coll].length === before) throw new HttpError(404, "not found");
      cascade(coll, id);
      save(); return { id, deleted: true };
    },
  };
}
function dropWhere(coll, pred) {
  const gone = store[coll].filter(pred).map((r) => r.id);
  store[coll] = store[coll].filter((r) => !pred(r));
  return gone;
}
function cascade(coll, id) {
  if (coll === "teams") {
    dropWhere("players", (r) => r.teamId === id).forEach((pid) => cascade("players", pid));
    dropWhere("matches", (r) => r.homeTeamId === id || r.awayTeamId === id)
      .forEach((mid) => cascade("matches", mid));
    dropWhere("lineups", (r) => r.teamId === id);
    dropWhere("liberoAssignments", (r) => r.teamId === id);
    dropWhere("stats", (r) => r.teamId === id);
    dropWhere("liberoLogs", (r) => r.teamId === id);
  } else if (coll === "matches") {
    dropWhere("sets", (r) => r.matchId === id).forEach((sid) => cascade("sets", sid));
  } else if (coll === "sets") {
    dropWhere("lineups", (r) => r.setId === id);
    dropWhere("liberoAssignments", (r) => r.setId === id);
    dropWhere("stats", (r) => r.setId === id);
    dropWhere("liberoLogs", (r) => r.setId === id);
  } else if (coll === "players") {
    dropWhere("lineups", (r) => r.playerId === id);
    dropWhere("liberoAssignments", (r) => r.liberoPlayerId === id);
    dropWhere("stats", (r) => r.playerId === id);
    dropWhere("liberoLogs", (r) => r.liberoPlayerId === id || r.replacedPlayerId === id);
  }
}
const CRUD = Object.fromEntries(COLLECTIONS.map((c) => [c, crud(c)]));

function publicStore() {
  const { apiKeyHash, ...rest } = store;
  return rest;
}
function importStore(body) {
  if (!body || typeof body !== "object") throw new HttpError(400, "body must be a store object");
  const keepHash = store.apiKeyHash, s = emptyStore();
  for (const k of COLLECTIONS) if (Array.isArray(body[k])) s[k] = body[k];
  if (body.meta && typeof body.meta === "object") s.meta = body.meta;
  s.nextIds = Object.assign(emptyStore().nextIds, body.nextIds || {});
  for (const c of COLLECTIONS) {
    const maxId = s[c].reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);
    s.nextIds[c] = Math.max(s.nextIds[c] || 1, maxId + 1);
  }
  store = s; store.apiKeyHash = keepHash; save();
  return { ok: true, updatedAt: store.updatedAt,
    counts: Object.fromEntries(COLLECTIONS.map((c) => [c, store[c].length])) };
}
function summary() {
  const now = Date.now();
  const upcoming = CRUD.matches.list()
    .filter((m) => m.status === "upcoming" && Date.parse(m.matchDate) >= now - 86400000)
    .slice(0, 10)
    .map((m) => ({ ...m,
      homeTeam: (store.teams.find((t) => t.id === m.homeTeamId) || {}).name || null,
      awayTeam: (store.teams.find((t) => t.id === m.awayTeamId) || {}).name || null }));
  return { counts: Object.fromEntries(COLLECTIONS.map((c) => [c, store[c].length])),
    upcoming, updatedAt: store.updatedAt };
}

const FILTERS = {
  players: ["teamId"], matches: ["status", "homeTeamId", "awayTeamId"],
  sets: ["matchId", "status"], lineups: ["setId", "teamId", "playerId"],
  liberoAssignments: ["setId", "teamId"], stats: ["setId", "teamId", "playerId"],
  liberoLogs: ["setId", "teamId"],
};
function route(method, seg, query, body) {
  const [res, a, b] = seg;
  if (res === "snapshot" && method === "GET")
    return { ...Object.fromEntries(COLLECTIONS.map((c) => [c, CRUD[c].list()])),
      meta: store.meta, updatedAt: store.updatedAt };
  if (res === "summary" && method === "GET") return summary();
  if (res === "export" && method === "GET") return publicStore();
  if (res === "import" && method === "POST") return importStore(body);
  if (res === "auth" && a === "rotate" && method === "POST") {
    if (process.env.VOLLEYBALL_API_KEY)
      throw new HttpError(409, "key is set via VOLLEYBALL_API_KEY env var — change it there and restart");
    const key = newKey(); store.apiKeyHash = sha256(key); save();
    try { fs.writeFileSync(KEY_FILE, key + "\n", { mode: 0o600 }); } catch (e) {}
    return { apiKey: key, note: "Shown once. Old key no longer works. Also written to volleyball-api-key.txt next to the data file." };
  }
  const coll = RES[res];
  if (!coll) throw new HttpError(404, "unknown resource: " + res);
  const r = CRUD[coll];
  if (!a) {
    if (method === "GET") {
      let rows = r.list();
      for (const f of FILTERS[coll] || []) {
        const v = query.get(f);
        if (v != null) rows = rows.filter((row) => String(row[f]) === v);
      }
      if (coll === "matches") {
        const from = query.get("from"), to = query.get("to");
        rows = rows.filter((m) => (from == null || Date.parse(m.matchDate) >= Date.parse(from)) &&
          (to == null || Date.parse(m.matchDate) < Date.parse(to)));
      }
      return rows;
    }
    if (method === "POST") return r.create(body);
  }
  const id = Number(a);
  if (!Number.isInteger(id)) throw new HttpError(404, "not found");
  if (b) throw new HttpError(404, "not found");
  if (method === "GET") {
    const row = r.list().find((x) => x.id === id);
    if (!row) throw new HttpError(404, "not found");
    return row;
  }
  if (method === "PUT" || method === "PATCH") return r.update(id, body);
  if (method === "DELETE") return r.remove(id);
  throw new HttpError(405, "method not allowed");
}

function send(res, status, body, type = "application/json") {
  res.writeHead(status, { "Content-Type": type, "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, X-API-Key, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  if (req.method === "OPTIONS") return send(res, 204, "");
  if (p === "/health" || p === "/api/v1/health")
    return send(res, 200, { ok: true, service: "volleyball-api", build: BUILD, updatedAt: store.updatedAt });
  if (p === "/api/v1/docs" || p === "/docs") {
    try { return send(res, 200, fs.readFileSync(path.join(__dirname, "API.md"), "utf8"), "text/markdown"); }
    catch (e) { return send(res, 404, { error: "docs not found" }); }
  }
  if (p.startsWith("/api/v1/")) {
    if (!authed(req)) return send(res, 401, { error: "unauthorized — send Authorization: Bearer <api key> or X-API-Key" });
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c); });
    req.on("end", () => {
      let body = {};
      const text = Buffer.concat(chunks).toString("utf8");
      if (text) { try { body = JSON.parse(text); }
        catch (e) { return send(res, 400, { error: "body must be JSON" }); } }
      try {
        const seg = p.slice("/api/v1/".length).split("/").filter(Boolean).map(decodeURIComponent);
        const out = route(req.method, seg, url.searchParams, body);
        send(res, req.method === "POST" && seg.length === 1 && RES[seg[0]] ? 201 : 200, out);
      } catch (e) { send(res, e.status || 500, { error: e.message }); }
    });
    return;
  }
  send(res, 404, { error: "not found" });
});
if (require.main === module)
  server.listen(PORT, () => console.log("Volleyball API build " + BUILD + " on :" + PORT +
    "  health: /health  docs: /api/v1/docs"));
module.exports = { server, BUILD };
