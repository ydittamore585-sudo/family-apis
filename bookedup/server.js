/* BookedUp API — zero-dependency Node REST server.
 * Same record shapes as the on-device store (mobile/local-api.js,
 * localStorage key freshCleaning.web.data.v1) so a device can push/pull
 * whole-store sync, and Muse / any client can read/write clients,
 * appointments (incl. recurring), expenses, receipts, and income summary.
 *
 * Auth: one API key. Source of truth, in order:
 *   1. BOOKEDUP_API_KEY env var — only its SHA-256 hash is kept.
 *   2. Stored hash in the data file; on first run a key is generated and
 *      the plaintext written ONCE to bookedup-api-key.txt (mode 600)
 *      next to the data file. Read it there, then delete it if you like.
 * Rotate: POST /api/v1/auth/rotate (auth required) returns the new key
 * once; the old key stops working immediately. With BOOKEDUP_API_KEY
 * set, rotation is refused — change the env var instead.
 * Data: JSON file (BOOKEDUP_DATA_FILE, default ./bookedup-api-data.json),
 * atomic writes. Default port 8789 (Gather is 8787, Volleyball is 8788).
 * Single user, like the app: the one local admin owns every record.
 */
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const BUILD = "20261229.1";
const PORT = Number(process.env.PORT || 8789);
const DATA_FILE = process.env.BOOKEDUP_DATA_FILE || path.join(__dirname, "bookedup-api-data.json");
const KEY_FILE = process.env.BOOKEDUP_KEY_FILE || path.join(path.dirname(DATA_FILE), "bookedup-api-key.txt");
const MAX_BODY = 16 * 1024 * 1024; // receipts ride as data URLs
const RECEIPT_MAX_BYTES = 7 * 1024 * 1024; // desktop cap; web app caps at 1.5 MB on-device
const RECEIPT_ALLOWED_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"];
const COLLECTIONS = ["users", "clients", "appointments", "expenses"];

function emptyStore() {
  return { version: 1, updatedAt: 0, apiKeyHash: null,
    users: [], clients: [], appointments: [], expenses: [] };
}
let store = emptyStore();
function load() {
  try {
    const p = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    const s = emptyStore();
    for (const k of Object.keys(s)) if (p[k] !== undefined) s[k] = p[k];
    store = s;
  } catch (e) { if (e.code !== "ENOENT") console.error("data load:", e.message); }
}
function save() {
  store.updatedAt = Date.now();
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(store), { mode: 0o600 });
  fs.renameSync(tmp, DATA_FILE);
}
const nextId = (rows) => rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
function newKey() { return "bookedup_" + crypto.randomBytes(24).toString("base64url"); }
const nowIso = () => new Date().toISOString();
const iso = (v) => v == null ? null
  : (typeof v === "number" ? new Date(v).toISOString()
    : (isNaN(Date.parse(v)) ? v : new Date(v).toISOString()));

function ensureUser() {
  let user = store.users.find((u) => u.openId === "local_user_admin");
  if (!user) {
    user = { id: nextId(store.users), openId: "local_user_admin", name: "Local Admin",
      email: "admin@local.domain", loginMethod: "local", role: "admin",
      defaultMileageRate: "0.70", createdAt: nowIso(), updatedAt: nowIso(),
      lastSignedIn: nowIso() };
    store.users.push(user); save();
  }
  return user;
}

load();
if (process.env.BOOKEDUP_API_KEY) {
  store.apiKeyHash = sha256(process.env.BOOKEDUP_API_KEY); save();
} else if (!store.apiKeyHash) {
  const key = newKey();
  store.apiKeyHash = sha256(key); save();
  fs.writeFileSync(KEY_FILE, key + "\n", { mode: 0o600 });
  console.log("BookedUp API key generated — read it once from: " + KEY_FILE);
}
ensureUser();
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

// Field whitelists/defaults/sorting mirror mobile/local-api.js.
const SPECS = {
  clients: { fields: ["name", "address", "phone", "email", "defaultRate", "notes",
      "roundtripMiles", "travelNotes"],
    required: ["name"], defaults: { defaultRate: "150.00" },
    sort: (a, b) => String(a.name).localeCompare(String(b.name)) },
  appointments: { fields: ["clientId", "appointmentDate", "durationHours", "amount",
      "status", "paymentStatus", "serviceNotes"],
    required: ["clientId", "appointmentDate"],
    defaults: { durationHours: "3.0", amount: "150.00", status: "pending", paymentStatus: "unpaid" },
    coerce: { clientId: Number, appointmentDate: iso },
    fk: { clientId: "clients" },
    sort: (a, b) => String(b.appointmentDate).localeCompare(String(a.appointmentDate)) },
  expenses: { fields: ["category", "title", "amount", "miles", "ratePerMile",
      "expenseDate", "notes", "receiptFile", "receiptUrl"],
    required: ["category", "title", "amount", "expenseDate"],
    defaults: { ratePerMile: "0.70" },
    coerce: { expenseDate: iso },
    sort: (a, b) => String(b.expenseDate).localeCompare(String(a.expenseDate)) },
};
function decorate(coll, row) {
  const r = { ...row };
  if (coll === "appointments") {
    const c = store.clients.find((x) => x.id === Number(row.clientId));
    r.clientName = c ? c.name : undefined;
    r.clientAddress = c ? c.address : undefined;
  }
  return r;
}
function checkFk(coll, row) {
  const fk = SPECS[coll].fk || {};
  for (const [field, target] of Object.entries(fk)) {
    if (row[field] != null && !store[target].some((r) => r.id === Number(row[field])))
      throw new HttpError(400, field + " " + row[field] + " not found in " + target);
  }
}
function crud(coll) {
  const spec = SPECS[coll];
  return {
    list: () => [...store[coll]].sort(spec.sort || ((a, b) => a.id - b.id))
      .map((r) => decorate(coll, r)),
    create(body) {
      (spec.required || []).forEach((f) => need(body, f));
      const row = { id: nextId(store[coll]), userId: ensureUser().id,
        createdAt: nowIso(), updatedAt: nowIso() };
      for (const f of spec.fields)
        row[f] = spec.coerce && spec.coerce[f] ? spec.coerce[f](body[f])
          : (body[f] ?? (spec.defaults || {})[f] ?? null);
      checkFk(coll, row);
      store[coll].push(row); save();
      return decorate(coll, row);
    },
    update(id, body) {
      const row = store[coll].find((r) => r.id === id);
      if (!row) throw new HttpError(404, "not found");
      const next = { ...row };
      for (const f of spec.fields) if (body[f] !== undefined)
        next[f] = spec.coerce && spec.coerce[f] ? spec.coerce[f](body[f]) : body[f];
      checkFk(coll, next);
      Object.assign(row, next, { updatedAt: nowIso() });
      save(); return decorate(coll, row);
    },
    remove(id) {
      const before = store[coll].length;
      store[coll] = store[coll].filter((r) => r.id !== id);
      if (store[coll].length === before) throw new HttpError(404, "not found");
      save(); return { id, deleted: true };
    },
  };
}
const CRUD = { clients: crud("clients"), appointments: crud("appointments"),
  expenses: crud("expenses") };

// Recurring appointments — ported from local-api.js buildRecurringDates.
function buildRecurringDates(startDate, frequency, count) {
  const dates = [], current = new Date(startDate);
  const anchorDay = current.getDate();
  const anchorIsMonthEnd = anchorDay ===
    new Date(current.getFullYear(), current.getMonth() + 1, 0).getDate();
  for (let i = 0; i < count; i++) {
    dates.push(new Date(current));
    if (frequency === "weekly") current.setDate(current.getDate() + 7);
    else if (frequency === "biweekly") current.setDate(current.getDate() + 14);
    else {
      current.setDate(1);
      current.setMonth(current.getMonth() + 1);
      const lastDay = new Date(current.getFullYear(), current.getMonth() + 1, 0).getDate();
      current.setDate(anchorIsMonthEnd ? lastDay : Math.min(anchorDay, lastDay));
    }
  }
  return dates;
}
function createRecurring(body) {
  need(body, "clientId"); need(body, "startDate"); need(body, "frequency"); need(body, "count");
  if (!["weekly", "biweekly", "monthly"].includes(body.frequency))
    throw new HttpError(400, "frequency must be weekly, biweekly, or monthly");
  const count = Number(body.count);
  if (!Number.isInteger(count) || count < 1 || count > 104)
    throw new HttpError(400, "count must be 1-104");
  const existingKeys = new Set(store.appointments
    .filter((a) => a.clientId === Number(body.clientId))
    .map((a) => a.clientId + ":" + new Date(a.appointmentDate).getTime()));
  const dates = buildRecurringDates(body.startDate, body.frequency, count)
    .filter((d) => !existingKeys.has(Number(body.clientId) + ":" + d.getTime()));
  const created = dates.map((d) => CRUD.appointments.create({
    clientId: body.clientId, appointmentDate: d.toISOString(),
    durationHours: body.durationHours, amount: body.amount,
    status: "pending", paymentStatus: "unpaid", serviceNotes: body.serviceNotes }));
  return { success: true, count: created.length,
    skippedDuplicates: count - created.length, appointments: created };
}

// Income summary — ported from local-api.js getIncomeSummaryByUserId.
function incomeSummary() {
  const appointments = store.appointments, expenses = store.expenses;
  const nowDate = new Date();
  const year = nowDate.getUTCFullYear(), month = nowDate.getUTCMonth(), day = nowDate.getUTCDate();
  const mondayOffset = (nowDate.getUTCDay() + 6) % 7;
  const weekStart = new Date(Date.UTC(year, month, day - mondayOffset));
  const weekEnd = new Date(weekStart); weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
  const monthly = new Map(), categories = new Map();
  let totalEarnings = 0, weekEarnings = 0, monthEarnings = 0, yearEarnings = 0, unpaidBalance = 0;
  let totalExpenses = 0, weekExpenses = 0, monthExpenses = 0, yearExpenses = 0;
  for (const row of appointments) {
    const amount = Number(row.amount ?? 0), date = new Date(row.appointmentDate);
    if (row.status === "completed") {
      totalEarnings += amount;
      if (date >= weekStart && date < weekEnd) weekEarnings += amount;
      if (date.getUTCFullYear() === year && date.getUTCMonth() === month) monthEarnings += amount;
      if (date.getUTCFullYear() === year) yearEarnings += amount;
      const key = date.getUTCFullYear() + "-" + String(date.getUTCMonth() + 1).padStart(2, "0");
      monthly.set(key, (monthly.get(key) || 0) + amount);
    }
    if (row.paymentStatus === "unpaid" && row.status !== "cancelled") unpaidBalance += amount;
  }
  for (const exp of expenses) {
    const eAmount = Number(exp.amount ?? 0), eDate = new Date(exp.expenseDate);
    totalExpenses += eAmount;
    categories.set(exp.category, (categories.get(exp.category) || 0) + eAmount);
    if (eDate >= weekStart && eDate < weekEnd) weekExpenses += eAmount;
    if (eDate.getUTCFullYear() === year && eDate.getUTCMonth() === month) monthExpenses += eAmount;
    if (eDate.getUTCFullYear() === year) yearExpenses += eAmount;
  }
  const money = (v) => v.toFixed(2);
  return { totalEarnings: money(totalEarnings), weekEarnings: money(weekEarnings),
    monthEarnings: money(monthEarnings), yearEarnings: money(yearEarnings),
    unpaidBalance: money(unpaidBalance), totalExpenses: money(totalExpenses),
    weekExpenses: money(weekExpenses), monthExpenses: money(monthExpenses),
    yearExpenses: money(yearExpenses), netProfit: money(totalEarnings - totalExpenses),
    monthlyBreakdown: [...monthly.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-12).map(([m, amount]) => ({ month: m, amount: money(amount) })),
    categoryBreakdown: [...categories.entries()]
      .map(([category, amount]) => ({ category, amount: money(amount) })) };
}

function uploadReceipt(body) {
  if (!RECEIPT_ALLOWED_TYPES.includes(body.contentType))
    throw new HttpError(400, 'Unsupported receipt file type "' + body.contentType +
      '". Allowed: PNG, JPEG, GIF, WebP, PDF.');
  const b64 = String(body.base64Data || "");
  if (!b64) throw new HttpError(400, "Receipt file is empty.");
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const bytes = Math.floor((b64.length * 3) / 4) - padding;
  if (bytes > RECEIPT_MAX_BYTES)
    throw new HttpError(413, "Receipt is " + (bytes / 1048576).toFixed(1) +
      " MB; the maximum is 7 MB.");
  return { url: "data:" + body.contentType + ";base64," + b64 };
}

function publicStore() {
  const { apiKeyHash, ...rest } = store;
  return rest;
}
function importStore(body) {
  if (!body || typeof body !== "object") throw new HttpError(400, "body must be a store object");
  const keepHash = store.apiKeyHash, s = emptyStore();
  for (const k of COLLECTIONS) if (Array.isArray(body[k])) s[k] = body[k];
  store = s; store.apiKeyHash = keepHash; save();
  ensureUser();
  return { ok: true, updatedAt: store.updatedAt,
    counts: Object.fromEntries(COLLECTIONS.map((c) => [c, store[c].length])) };
}

const FILTERS = { appointments: ["clientId", "status", "paymentStatus"],
  expenses: ["category"] };
function route(method, seg, query, body) {
  const [res, a, b] = seg;
  if (res === "snapshot" && method === "GET")
    return { users: store.users, clients: CRUD.clients.list(),
      appointments: CRUD.appointments.list(), expenses: CRUD.expenses.list(),
      updatedAt: store.updatedAt };
  if (res === "export" && method === "GET") return publicStore();
  if (res === "import" && method === "POST") return importStore(body);
  if (res === "income" && a === "summary" && method === "GET") return incomeSummary();
  if (res === "settings" && method === "GET") return { ...ensureUser() };
  if (res === "settings" && a === "mileage-rate" && method === "PUT") {
    need(body, "defaultMileageRate");
    const user = ensureUser();
    user.defaultMileageRate = String(body.defaultMileageRate);
    user.updatedAt = nowIso(); save();
    return { ...user };
  }
  if (res === "receipts" && method === "POST" && !a) return uploadReceipt(body);
  if (res === "auth" && a === "rotate" && method === "POST") {
    if (process.env.BOOKEDUP_API_KEY)
      throw new HttpError(409, "key is set via BOOKEDUP_API_KEY env var — change it there and restart");
    const key = newKey(); store.apiKeyHash = sha256(key); save();
    try { fs.writeFileSync(KEY_FILE, key + "\n", { mode: 0o600 }); } catch (e) {}
    return { apiKey: key, note: "Shown once. Old key no longer works. Also written to bookedup-api-key.txt next to the data file." };
  }
  const r = CRUD[res];
  if (!r) throw new HttpError(404, "unknown resource: " + res);
  if (!a) {
    if (method === "GET") {
      let rows = r.list();
      for (const f of FILTERS[res] || []) {
        const v = query.get(f);
        if (v != null) rows = rows.filter((row) => String(row[f]) === v);
      }
      const dateField = res === "appointments" ? "appointmentDate"
        : res === "expenses" ? "expenseDate" : null;
      if (dateField) {
        const from = query.get("from"), to = query.get("to");
        rows = rows.filter((row) =>
          (from == null || Date.parse(row[dateField]) >= Date.parse(from)) &&
          (to == null || Date.parse(row[dateField]) < Date.parse(to)));
      }
      if (res === "clients" && query.get("q")) {
        const q = query.get("q").toLowerCase();
        rows = rows.filter((row) => String(row.name).toLowerCase().includes(q));
      }
      return rows;
    }
    if (method === "POST") return r.create(body);
  }
  if (res === "appointments" && a === "recurring" && method === "POST")
    return createRecurring(body);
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
    return send(res, 200, { ok: true, service: "bookedup-api", build: BUILD, updatedAt: store.updatedAt });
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
        send(res, req.method === "POST" && seg.length === 1 && CRUD[seg[0]] ? 201 : 200, out);
      } catch (e) { send(res, e.status || 500, { error: e.message }); }
    });
    return;
  }
  send(res, 404, { error: "not found" });
});
if (require.main === module)
  server.listen(PORT, () => console.log("BookedUp API build " + BUILD + " on :" + PORT +
    "  health: /health  docs: /api/v1/docs"));
module.exports = { server, BUILD };
