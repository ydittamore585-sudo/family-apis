# Family APIs (cloud)

One cloud service hosting all three app APIs, so they are **not** just on
the home PC. The home PC copies stay as fallback.

| App | Cloud path | Home PC fallback |
|---|---|---|
| Gather Family Calendar | `/gather/api/v1/...` | `192.168.1.226:8787` |
| Volleyball Tracker | `/volleyball/api/v1/...` | `192.168.1.226:8788` |
| BookedUp | `/bookedup/api/v1/...` | `192.168.1.226:8789` |

Each sub-API is the exact same zero-dependency Node server as on the home
PC (copies in `gather/`, `volleyball/`, `bookedup/` — refresh with
`scripts/sync-from-apps.sh`), with its **own API key** and **own data
file** on one persistent disk.

## Hosting / cost (Render)

`render.yaml` = one **Starter** web service (0.5 CPU / 512 MB, always on,
**$7/mo**) + **1 GB persistent disk** (**$0.25/mo**) mounted at
`/var/data`. Total **~$7.25/mo** for all three APIs with durable storage.

Render's free plan has **no persistent disk** (data resets on
restart/redeploy) and sleeps after 15 min idle — not acceptable as the
primary, so the blueprint pins `plan: starter`. Three separate Starter
services would be ~$21.75/mo; one combined service is the cheap durable
option.

## Deploy (one-time, ~2 minutes in the Render dashboard)

1. Go to https://dashboard.render.com → **New +** → **Blueprint**.
2. Connect/select the GitHub repo **`ydittamore585-sudo/family-apis`**
   (branch `main`). If Render asks to install its GitHub app, allow it
   for that repo.
3. Render reads `render.yaml` and shows one service, `family-apis`,
   Starter plan + 1 GB disk. Click **Apply** / **Create**.
   - If it offers a free plan instead, pick **Starter ($7/mo)** — free
     loses the disk and the data.
   - Payment method on file is required for the paid plan/disk.
4. Wait for the deploy to go green, then open
   `https://family-apis.onrender.com/health` (if the name was taken,
   Render appends a suffix — use the URL shown in the dashboard).
5. Get the three API keys: service → **Environment** →
   `GATHER_API_KEY`, `VOLLEYBALL_API_KEY`, `BOOKEDUP_API_KEY`
   (Render generated them). Paste each into its app/client settings.
   Never put them in chat or git. To rotate one, edit its value in
   Environment and redeploy (old value dies on restart).

Verify: `GET /health`, `/gather/health`, `/volleyball/health`,
`/bookedup/health` (no auth), then an authed call per app, e.g.
`GET /volleyball/api/v1/summary` with `Authorization: Bearer <key>`.

## Data / sync notes

- Cloud data starts empty. Seed it from the home PC (or a device) with
  each app's whole-store sync: `GET /api/v1/export` on the source,
  `POST /api/v1/import` on the cloud mount (same key rules per app).
  Sync is whole-store last-write-wins — don't edit both sides at once.
- Disk snapshots/restore and disk resize are in the Render dashboard
  under the service's **Disks** page. Disk can only grow, not shrink.
- Android apps are on-device-only today (no INTERNET permission in
  Volleyball/Gather builds), so cloud sync from the phone needs a future
  app build; Muse/web/desktop clients can use the cloud APIs now.

## Local run / test

```
node server.js   # PORT=10000, DATA_DIR=./data
npm test
```
