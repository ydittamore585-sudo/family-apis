# BookedUp API

Zero-dependency Node REST API, same pattern as Gather API. Record shapes
match the on-device store (`mobile/local-api.js`, localStorage key
`freshCleaning.web.data.v1`), so whole-store sync is a straight push/pull.

- Default port **8789** (Gather 8787, Volleyball 8788)
- Health (no auth): `GET /health` → `{ok, service:"bookedup-api", build, updatedAt}`
- Docs (no auth): `GET /api/v1/docs`
- Auth: `Authorization: Bearer <key>` or `X-API-Key: <key>` on every
  `/api/v1/*` call. Only the SHA-256 hash is stored server-side.
- First run generates a key to `bookedup-api-key.txt` next to the data
  file. Read it there; never put it in chat/git. Rotate with
  `POST /api/v1/auth/rotate` (old key dies immediately). If
  `BOOKEDUP_API_KEY` env is set, change that instead.
- Data file: `BOOKEDUP_DATA_FILE` (default `./bookedup-api-data.json`),
  atomic writes. Single user: the local admin owns every record.

## Endpoints (all `/api/v1`, JSON, CORS `*`)

Whole-store sync (last-write-wins — warn before push/pull if the other
side may have newer edits):

- `GET snapshot` — users/clients/appointments/expenses + updatedAt
- `GET export` — raw store (no key hash), on-device store shape
- `POST import` — replace store with an exported/on-device store object

CRUD (`GET` list, `POST` create 201, `GET/PUT/PATCH/DELETE :id`):

- `clients` — required: name; defaults defaultRate `150.00`; search `?q=`
- `appointments` — required: clientId, appointmentDate (ISO);
  defaults durationHours `3.0`, amount `150.00`, status `pending`,
  paymentStatus `unpaid`; list rows carry `clientName`/`clientAddress`;
  filters `?clientId=&status=&paymentStatus=&from=&to=`
- `expenses` — required: category, title, amount, expenseDate;
  filters `?category=&from=&to=`

Extras:

- `POST appointments/recurring` — `{clientId, startDate, frequency:
  weekly|biweekly|monthly, count, durationHours?, amount?, serviceNotes?}`;
  duplicates (same client + date) are skipped, returns
  `{success, count, skippedDuplicates, appointments}`
- `GET income/summary` — earnings/expenses week/month/year/total,
  unpaidBalance, netProfit, monthly + category breakdowns (same math
  as the app)
- `GET settings` / `PUT settings/mileage-rate` `{defaultMileageRate}`
- `POST receipts` — `{contentType, base64Data}` → `{url: "data:..."}`;
  PNG/JPEG/GIF/WebP/PDF, max 7 MB (desktop cap)

Foreign keys enforced: appointment `clientId` must exist (400 otherwise).

## Run / deploy (new PC, like Gather)

Local: `node server.js` (or `npm start`), test: `npm test`.

New PC: copy this folder to `C:\HomeServer\bookedup-api\`, then run
`install-windows.ps1` from that folder (creates the `BookedUpApi`
scheduled task at logon + `BookedUpApi-8789` firewall rule; firewall
step needs an admin PowerShell). Then:

- LAN: `http://192.168.1.226:8789/health`
- Tailscale: `http://100.100.176.68:8789/health`
- Key: `C:\HomeServer\bookedup-api\bookedup-api-key.txt`

Note: the Android app is on-device-only today, so app-side sync needs a
future build; this API is ready for Muse/web/desktop clients now, and
export/import matches the on-device store shape for that future sync.
