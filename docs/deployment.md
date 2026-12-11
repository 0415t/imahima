# Deployment (Railway, Web + API on one service)

## Architecture

One Railway service (Railpack, Node 24.15.0 / npm 11.12.1) serves everything from one origin:

- `/api/*` – Express API (JSON). Unknown `/api/*` paths return JSON `404 {"error":"Not found"}`.
- everything else – Expo Web static export (`dist/`). `/` is the intro page, `/sign-in`, `/home`, ... resolve to
  their `*.html`. Unknown pages return `+not-found.html` with status 404 (no SPA fallback).
- Cache: hashed `_expo/static` and `assets` files are `immutable` (1 year); HTML and other files are `no-cache`;
  404 pages are `no-store`.

The server runs with `tsx` (a regular dependency) via `npm run server`. In production it refuses to start if
`dist/index.html` is missing.

The separate development Railway API uses `NODE_ENV=production` for runtime hardening with
`IMAHIMA_SERVER_MODE=api-only` and `IMAHIMA_TARGET_ENV=development`. It does not build or serve Web files.
Startup requires the exact development Supabase project, both dedicated development LOGIN URLs with
verified TLS, the development CA, the recovery challenge secret, and Railway edge IP trust. Missing or
mismatched values fail startup; live LOGIN role and membership checks remain enforced on verifier requests.
There is no production-target fallback. Keep all notification workers off
and `PUSH_DELIVERY_MODE=disabled` for the initial deployment. Enabling controlled-test delivery is a later,
separately reviewed operation and requires hashes for the managed test device tokens.

For the API-only service, do not run the Web export or the production-bound `verify-runtime` command. Use
the start command `node scripts/db/native-login-settings.mjs write-ca && npm run server`; the API runtime
checks its API-only target at startup and the device verifier checks the dedicated LOGIN roles on requests.

## Build and start

| Step | Command |
| --- | --- |
| Install | `npm ci` (Railpack default) |
| Build (Custom Build Command) | `npm run build:web` (output `dist/`, gitignored) |
| Start (Web + native, Custom Start Command) | `node scripts/db/native-login-settings.mjs write-ca && node --import tsx scripts/db/native-logins.mjs verify-runtime && npm run server` |
| Local check | `npm run build:web && NODE_ENV=production npm run server` |

Production-mode smoke test (Windows, dummy Supabase values): startup succeeded and `/api/health` 200, `/`, `/sign-in`,
`/home` 200, `/nope` and `/health` HTML 404, `/api/nope` JSON 404. The libuv assertion
(`UV_HANDLE_CLOSING`, exit -1073740791) seen afterwards came from force-killing the child process from the test
harness on Windows, not from server startup or serving; it is recorded separately from the normal startup result.

## Railway settings (to configure manually)

- Root Directory: repository root; Builder: Railpack; Build Command: `npm run build:web`; Start Command: use the Web + native command above
- Public port 8080 (Railway injects `PORT`; the server honors it)
- Healthcheck Path: `/api/health`
- 1 replica, always on. Do not scale out (rate limiting and workers are per process).
- Variables: see below. Enable "Wait for CI" only after the `web-build` check is confirmed.

## Environment variables

| Name | Phase | Kind | Notes |
| --- | --- | --- | --- |
| `EXPO_PUBLIC_SUPABASE_URL` | build | public | embedded in the Web bundle |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | build | public | publishable or legacy anon key; never a server key |
| `EXPO_PUBLIC_API_URL` | build (native/dev) | public | server origin; `/api` is appended. Not needed for production Web (same origin) |
| `NODE_ENV=production` | runtime | – | enables strict validation and the `dist/` check |
| `PORT` | runtime | – | set by Railway |
| `SUPABASE_URL` | runtime | server | https required in production |
| `SUPABASE_SERVICE_ROLE_KEY` | runtime consumer | **secret** | never embedded in Web output or printed by the build |
| `GROUP_RATE_SECRET` | runtime | **secret** | recommended; falls back to the service role key |
| `DEVICE_RECOVERY_CHALLENGE_SECRET` | runtime | **secret** | 64 hex chars if used |
| `DEVICE_VERIFIER_DATABASE_URL` | runtime | **secret** | dedicated device LOGIN through Session pooler 5432, verified TLS |
| `DEVICE_RECOVERY_DATABASE_URL` | runtime | **secret** | dedicated recovery LOGIN through the same pooler, verified TLS |
| `SUPABASE_DB_CA_BASE64` | runtime | CA certificate | start command writes `/tmp/imahima-supabase-db-ca.crt`; URLs use this Linux path |
| `WEB_DIST_DIR` | runtime | – | optional, default `./dist` |
| `TRUST_RAILWAY_EDGE_IP` | runtime | – | set `true` on Railway only: use Railway's `X-Real-IP` for IP rate limits |
| `FREE_END_NOTIFICATIONS_ENABLED`, `MEMBER_FREE_NOTIFICATIONS_ENABLED`, `CHAT_MESSAGE_NOTIFICATIONS_ENABLED` | runtime | – | explicitly set all three to `false` in Railway Variables for the first release |
| `EXPO_ACCESS_TOKEN` | runtime | secret | only with notifications |

Startup validation (`server/config.ts`) fails fast on missing/invalid required values without printing them.
CI (`web-build`) builds with dummy server secrets in the environment and verifies none appear in `dist/`.
Railway Variables can also be supplied during builds: do not print environment variables or expose server keys through `EXPO_PUBLIC_*`.

The native-ready start command materializes the CA, checks both dedicated connections with the production Pool,
then starts Express only after certificate/hostname/role verification succeeds. `tsx`, `pg`, and the server's
other imports are regular root dependencies, not development-only dependencies. The deployment source must retain
`scripts/db/*.mjs`, `scripts/db/provision-catalog.sql`, `scripts/db/ledger.mjs`, and
`verification/issue35/sql-transactions.mjs`; `.runtime` and local certificates are not uploaded.
See [native LOGIN setup](native-login-setup.md) for secret export and future Railway verification, and
[new DB provisioning](supabase-provisioning.md) for the 41-migration bootstrap. Starting the service does not
apply migrations, create LOGINs, or change the bootstrap checkpoint. Keep notification workers off.

## Search indexing during development

`WEB_NOINDEX` is a server runtime variable, independent of `NODE_ENV` and the Web build.
When unset or set to `true`, Web responses include `X-Robots-Tag: noindex, nofollow`.
Only the exact value `false` disables this header; empty or invalid values retain noindex.
This also covers static assets and Web 404 responses, including HEAD requests. `/api` responses
are handled before Web serving and are unaffected. No blanket `robots.txt` Disallow is added.
Noindex is a crawler directive, not authentication or access control.

For formal release, after approval set `WEB_NOINDEX=false` in the production service and restart
or deploy it through the normal approved process. Verify that GET/HEAD responses for `/`,
`/sign-in` and a missing Web page have no `X-Robots-Tag`, and that `/api/health` remains healthy.
To restore noindex, remove the variable or set it to `true` and restart/deploy again.
Changing this variable needs no Web rebuild; already indexed pages may take time to disappear
after crawlers revisit them. Local Expo development serving does not use the Express middleware.

## API path changes

All routes moved under `/api`; the old paths are removed (404).

| Old | New |
| --- | --- |
| `/health` | `/api/health` |
| `/profiles/me/is-free[/toggle\|/extend\|/extend-from-notification]` | `/api/profiles/...` |
| `/groups...`, `/groups/:id/messages...` | `/api/groups...` |
| `/device-recovery/*`, `/device-recovery/recovery/*` | `/api/device-recovery/...` |

Clients build URLs through `lib/api-url.ts` (native/dev, `EXPO_PUBLIC_API_URL`) and `lib/api-url.web.ts`
(production Web: `window.location.origin`). `lib/api-base.ts` appends `/api` exactly once. Native builds distributed
before this change call the old paths and will break; ship a new native build.

## Auth

Email confirmation links land on the Supabase Site URL; the Web client strips `#access_token`-style fragments
from the URL (`lib/auth-url.ts`) and the user signs in manually. Supabase production settings (Site URL,
Redirect URLs, email confirmation) are not changed by this repository.

## Remaining before public release

- Set Supabase Site URL / Redirect URLs to the production origin; confirm "Confirm email" is on.
- For a fresh project, apply the 41 migrations in ledger order with the dedicated runner, then audit and activate cron.
  For the current production project this has already been completed according to the operator's report; do not replay SQL.
  Dedicated native LOGIN creation, verification and follow-up audit are also operator-reported complete. Use the native
  follow-up audit rather than rewriting the initial bootstrap checkpoint. These reports do not establish Railway runtime readiness.
- **IP rate limiting (resolved by opt-in)**: Railway staff state (Railway Central Station, "X-Real-IP Header Trust and
  Spoofing Protection for API Rate Limiting") that the public HTTP edge overwrites `X-Real-IP`, `X-Forwarded-For`,
  `X-Forwarded-Proto` and `X-Forwarded-Host`, and recommend `X-Real-IP` for IP rate limiting; the socket peer is
  Railway's proxy. Express `trust proxy` stays OFF. `server/client-ip.ts` reads only `X-Real-IP` and only when
  `TRUST_RAILWAY_EDGE_IP=true` (set it in Railway Variables); invalid/multiple values fall back to the socket address and
  IPv6 clients are bucketed by /64. Group create/join and device-recovery limits use it; per-user limits are unchanged.
  Residual risk: Railway offers no signed header or listener restriction, so other services in the same project can
  reach the port over the private network and forge `X-Real-IP`. Keep the project to this one service (or trusted
  ones) and do not expose the service via TCP proxy. Railway states these details may change; re-check at release.
  Without the variable, all users share one IP bucket (startup warns).
- Push is denied when `NODE_ENV=production`; workers stay disabled for this release.
- Verify DB connectivity (pooler/TLS) from Railway.
