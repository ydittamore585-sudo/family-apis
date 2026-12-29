import assert from "node:assert";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "family-apis-"));
const port = 18790;
const env = { ...process.env, PORT: String(port), DATA_DIR: dir,
  GATHER_API_KEY: "test-gather-key", VOLLEYBALL_API_KEY: "test-volleyball-key",
  BOOKEDUP_API_KEY: "test-bookedup-key" };
const srv = spawn("node", [new URL("./server.js", import.meta.url).pathname], { env });
const base = `http://127.0.0.1:${port}`;
async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(base + "/health"); if (r.ok) return r.json(); } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
}
try {
  const health = await waitHealth();
  assert.equal(health.ok, true);
  assert.deepEqual(Object.keys(health.apps).sort(), ["bookedup", "gather", "volleyball"]);

  const call = async (method, p, key, body) => {
    const r = await fetch(base + p, { method,
      headers: { "Content-Type": "application/json",
        ...(key ? { Authorization: "Bearer " + key } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json().catch(() => null) };
  };

  // each app health + auth isolation (one app's key does not open another)
  for (const app of ["gather", "volleyball", "bookedup"]) {
    const h = await call("GET", `/${app}/health`);
    assert.equal(h.json.ok, true, app + " health");
  }
  assert.equal((await call("GET", "/gather/api/v1/members", "test-volleyball-key")).status, 401);
  assert.equal((await call("GET", "/volleyball/api/v1/teams", "test-gather-key")).status, 401);
  assert.equal((await call("GET", "/bookedup/api/v1/clients", null)).status, 401);

  // write + read back in each app through the mount prefix
  const m = await call("POST", "/gather/api/v1/members", "test-gather-key", { name: "Austin" });
  assert.equal(m.status, 201);
  const t = await call("POST", "/volleyball/api/v1/teams", "test-volleyball-key",
    { name: "Cumberland Raiders", shortName: "CMS" });
  assert.equal(t.status, 201);
  const c = await call("POST", "/bookedup/api/v1/clients", "test-bookedup-key",
    { name: "Jane Doe" });
  assert.equal(c.status, 201);
  assert.equal((await call("GET", "/gather/api/v1/snapshot", "test-gather-key"))
    .json.members.length, 1);
  assert.equal((await call("GET", "/volleyball/api/v1/summary", "test-volleyball-key"))
    .json.counts.teams, 1);
  assert.equal((await call("GET", "/bookedup/api/v1/income/summary", "test-bookedup-key"))
    .json.totalEarnings, "0.00");

  // data files landed in DATA_DIR (the durable disk on Render)
  for (const f of ["gather-data.json", "volleyball-api-data.json", "bookedup-api-data.json"])
    assert.ok(fs.existsSync(path.join(dir, f)), f + " exists");

  assert.equal((await call("GET", "/nope/health")).status, 404);
  console.log("family-apis cloud tests pass");
} finally {
  srv.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
