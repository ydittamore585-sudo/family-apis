# Volleyball Tracker API

Zero-dependency Node REST API, same pattern as Gather API. Record shapes
match the app's local store (`volleyball-data.json` / `server/localStore.ts`),
so whole-store sync is a straight push/pull.

- Default port **8788** (Gather 8787, BookedUp 8789)
- Health (no auth): `GET /health` → `{ok, service:"volleyball-api", build, updatedAt}`
- Docs (no auth): `GET /api/v1/docs`
- Auth: `Authorization: Bearer <key>` or `X-API-Key: <key>` on every
  `/api/v1/*` call. Only the SHA-256 hash is stored server-side.
- First run generates a key to `volleyball-api-key.txt` next to the data
  file. Read it there; never put it in chat/git. Rotate with
  `POST /api/v1/auth/rotate` (old key dies immediately). If
  `VOLLEYBALL_API_KEY` env is set, change that instead.
- Data file: `VOLLEYBALL_DATA_FILE` (default `./volleyball-api-data.json`),
  atomic writes.

## Endpoints (all `/api/v1`, JSON, CORS `*`)

Whole-store sync (last-write-wins — warn before push/pull if the other
side may have newer edits):

- `GET snapshot` — all collections + meta + updatedAt
- `GET export` — raw store (no key hash), app-store shape
- `POST import` — replace store with an exported/app store object
- `GET summary` — counts + next upcoming matches with team names

CRUD (`GET` list, `POST` create 201, `GET/PUT/PATCH/DELETE :id`):

- `teams` — required: name, shortName
- `players` — required: teamId, name, jerseyNumber, position; filter `?teamId=`
- `matches` — required: homeTeamId, awayTeamId, matchDate (ISO);
  filters `?status=&homeTeamId=&awayTeamId=&from=&to=`
- `sets` (alias `match-sets`) — required: matchId, setNumber; filter `?matchId=&status=`
- `lineups` — required: setId, teamId, rotationPosition, playerId;
  filters `?setId=&teamId=&playerId=`
- `libero-assignments` — required: setId, teamId, liberoPlayerId
- `stats` (alias `player-stats`) — required: setId, teamId, playerId;
  kills/digs/aces/serviceErrors/attackAttempts/attackErrors/blocks/assists
- `libero-logs` — required: setId, teamId, liberoPlayerId, replacedPlayerId,
  rotationPosition, action (`in`/`out`)
- `users` — required: openId

Foreign keys are enforced on create/update (400 if the referenced row
doesn't exist). Deletes cascade: team → its players/matches and their
dependents; match → sets → lineups/libero/stats/logs; player → their
lineups/stats/libero rows.

## Run / deploy (new PC, like Gather)

Local: `node server.js` (or `npm start`), test: `npm test`.

New PC: copy this folder to `C:\HomeServer\volleyball-api\`, then run
`install-windows.ps1` from that folder (creates the `VolleyballApi`
scheduled task at logon + `VolleyballApi-8788` firewall rule; firewall
step needs an admin PowerShell). Then:

- LAN: `http://192.168.1.226:8788/health`
- Tailscale: `http://100.100.176.68:8788/health`
- Key: `C:\HomeServer\volleyball-api\volleyball-api-key.txt`

Note: the Android app has no INTERNET permission, so app-side sync needs
a future build; this API is ready for Muse/web/desktop clients now, and
export/import matches the app store shape for that future sync.
