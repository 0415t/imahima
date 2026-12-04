# Issue #72 backend contract and rollout

Specification: https://github.com/0415t/imahima/issues/72 and the approved notification-setting decisions in the implementation request.
Baseline: `80488881874c6e266d3c4312c48b5b24adb505d1`. Work branch: `feat/issue72-backend`.
This document authorizes no shared/production migration, deployment, Push enablement or main merge.

## API contracts

- `GET /api/groups`: preserves `groups[].id`, `name`, `next_offset`; adds `member_count` and `free_count` to each group. Counts include the whole group, not only a member page. SQL first selects the group page, then aggregates memberships in one query. Only the caller's active groups are returned. `is_free=true` with a NULL deadline is unlimited; deadlines at/before the evaluation time are OFF. Missing profiles cannot count as free.
- `POST /api/groups`: trimmed name of 1–30 Unicode code points. Old names over 30 remain readable and can be renamed to a valid new value. No truncation/backfill/global CHECK is applied. Malformed UTF-16 and NUL are rejected with 400 at the HTTP boundary, before any RPC.
- `PATCH /api/groups/:id`: `{ "name": "New name" }`; returns `{ "group": { "id": "…", "name": "New name" } }`. Auth identity determines the actor. A current member who is also `mvp_created_by` may rename. Non-creators receive 403; non-members/archived groups receive 404. A membership role of `owner` alone grants no authority. The room lock and membership recheck are inside the DB operation, as for join/leave. A creator who left cannot rename while absent; a creator who rejoins satisfies both conditions again.
- `GET /api/groups/:id/invite-code`: all current members may retrieve the existing code. No code regeneration, case conversion, preview or expiry/link feature is added. Current generation is six characters; the existing join contract accepts 6–64 ASCII alphanumerics. No code-expiry mechanism exists in the baseline, and none is introduced.
- Display-name update uses the existing Supabase/PostgREST `profiles` UPDATE with `{ username }`, filtered by the authenticated user's `id`, followed by `select('id,username').single()`. RLS enforces self-only writes. The existing DB trigger and `lib/display-name.ts` enforce the same 1–30-code-point normalization/prohibited-character policy as signup. Update `profiles.username`, not Auth metadata or legacy `users`. Do not expose a service-role key or trust a caller-supplied actor. No duplicate Express endpoint is added. Do not reflect a late response into another account's screen.
- `GET /api/profiles/me/notification-settings`: `{ "member_free": true, "chat_message": true, "free_end": true }` for an unset user.
- `PATCH /api/profiles/me/notification-settings`: any nonempty subset of those three boolean fields. Returns the resulting three-field object. Unknown keys, arrays, null and non-booleans are 400. The authenticated API resolves the actor; a caller cannot supply a different user. Auth failures are 401, unavailable auth/storage are 503. Responses are `Cache-Control: no-store`. The backing RPC is service-role-only; the private table is not exposed to client roles.

## Notification decisions

Defaults are ON for all three kinds. This does not override the production delivery restriction or turn on workers.
Partial writes use an atomic UPSERT against the latest locked row. Omitted keys retain their current values. For the same key, the later DB write wins. Reads do not overwrite settings.

The existing `authorize_notification_delivery` entry point checks settings for every delivery page after the existing owned-lease, validity and deadline checks. It creates/locks a default settings row even for previously unset recipients, so a preference write and a delivery decision serialize. Each kind retains its own blocked-through timestamp, advanced when OFF is written and when an OFF setting returns to ON. A delivery decision observing OFF or an occurrence at/before that kind's blocked-through timestamp marks that owned processing notification cancelled and returns no targets. Re-enabling settings never clears that history, even when the worker did not run while OFF. This applies to free-end, member-free and chat-message queues; it does not cancel an entire user's other notification types or change availability.

If OFF has committed before the decision obtains its settings lock, the decision refuses delivery. If authorization wins that order, a later OFF cannot revoke the already-issued permission. Provider submissions and in-flight authorized pages are not recallable. Partial page deliveries already accepted by Expo remain outside the cancellation guarantee. A same-lease acknowledgement of that confirmed acceptance may finalize cancelled work as `sent`; it never returns to a pending/retry state. Free-end/member-free completion RPCs permit this only for preference cancellation; chat completion already supported historical acceptance. Stale leases and failure retries remain rejected. No exactly-once delivery guarantee is added.

Missing/broken preference storage or lock timeout throws instead of authorizing. Existing sender error handling sends nothing for failed authorization. Queue/lease retry rules are unchanged. An OFF-to-ON change blocks pre-OFF work, OFF-time work and retries even if no authorization ran during OFF. Queue rows that become visible only after ON are still blocked using their original source occurrence time. Writing ON while already ON does not advance the cutoff. Other kinds' cutoffs are unchanged. Cancellation is materialized when the notification next reaches authorization; pending rows may still be claimed, but receive no send permission. For reminders, the logical five-minute window opening is used, clamped to the current free-period start for short timers. A delayed first poll after ON cannot turn an OFF-time reminder into new work. The existing, more conservative timestamp used for device-generation eligibility is preserved separately.

Installation locks, binding generation, registration revision, logout fences, event time, membership/free-period checks, message deletion, archives and expiration remain in force. The production controlled-delivery policy is unchanged.

## Chat notification content

New workers use `validate_chat_message_notification_v2`; the original RPC and its return type are preserved for old workers and the delivery authorizer. The new RPC reuses the original validation and adds the current group name. The sender name retains its existing enqueue-time snapshot. Message bodies retain the existing deletion check.

Notification title remains `imahima`; body is `group / sender: excerpt`. Preview copies remove controls and bound both graphemes and UTF-8 bytes; old long group names are shortened only in this display copy. Stored names/messages are unchanged. Provider expiration and the existing versioned routing payload are unchanged. No direct-navigation feature is implemented.

## Migrations and compatibility

Apply order after the existing 41-entry ledger:

1. `20261213000000_issue72_groups.sql`: group contracts and restricted room-name UPDATE grant for the trusted service role.
2. `20261214000000_issue72_notification_settings.sql`: private settings table, service-only settings RPC and replacement of the existing delivery authorizer with its original signature/ACL.
3. `20261215000000_issue72_chat_notification_group.sql`: additive v2 chat validation RPC.

Existing migrations are immutable. Each new migration is transactional and has lock/statement time limits. The ledger includes hashes, dependency order and rollout conditions.

Old API/worker compatibility:

- Old group readers can ignore added fields. Old code submitting names over 30 will be rejected after the group migration; notify frontend owners before rollout. Existing data is never rewritten.
- Old workers using the existing delivery authorization RPC inherit notification preferences from the DB replacement without a code change. The original chat validation RPC still works, but old workers retain the old notification wording.
- Historical/test-only worker implementations that bypass `authorize_notification_delivery` do **not** enforce preferences. They must not be enabled for real delivery. Production already requires the authorized path.
- New notification-settings APIs require migration 2. New chat workers require migration 3; a missing v2 RPC fails closed and must not be bypassed by falling back to the old word format.
- The existing Hosted provisioning/native-login engines are deliberately pinned to their reviewed **41-migration bootstrap**. They now select that validated prefix explicitly, preserving existing checkpoint hashes and resume/audit semantics when the repository gains feature migrations. They do not apply these feature migrations, and cannot audit a post-feature schema as an unchanged bootstrap. Feature rollout/audit needs a separately reviewed procedure; do not use bootstrap/resume to upgrade a populated environment.

## Future rollout and rollback conditions

These steps are planning only; separate approval is required for shared/production execution.

1. Review backups/restore, current ledger, role/ACL ownership, legacy group-name compatibility and active worker versions. Preserve registration restrictions and all production Push controls.
2. Stop/drain workers before schema changes, even if a worker is configured disabled. Confirm no bypass worker remains. Keep feature UI hidden until DB and API contracts are verified together.
3. Apply only the three new migrations in ledger order using the reviewed postgres role, separately committed transactions. Verify catalog/permissions and rejection cases. A failed transaction must leave no partial objects; do not blindly replay an uncertain commit.
4. Deploy the API/new worker version. Verify settings ownership, group access, message/expiry behavior and v2 RPC availability in the approved environment before exposing frontend features. This Issue does not authorize starting production Push.
5. If application rollback is needed, drain workers first and keep the new DB/settings intact. The immediately preceding main worker remains compatible with the old RPC plus updated authorizer, but notification wording rolls back. A worker that bypasses authorization is not an acceptable rollback target.
6. Do not restore the old authorizer or drop the settings migration after settings have been exposed: that would ignore OFF choices. If DB repair is necessary, keep workers stopped and use a reviewed forward repair or approved backup recovery. Do not replay old migrations or truncate legacy group names. Disabling the UI does not invalidate stored preferences.

## Verification

`tests/test-issue72-integration.mjs` uses only random owned Docker resources and the full migration ledger: fresh rebuild and populated 41-to-44 upgrade, group permissions/counts/legacy data, three real notification lease types, irreversible cancellation, unavailable-storage denial and two-session update/authorization ordering. No real Push transport is used.

API/format regressions are registered in `npm test`; the full-ledger test is required in CI. Existing signup tests exercise real PostgREST self-only display-name changes and invalid input. Existing DB, signup, timer HTTP, provisioning, native-login, logout and mocked-Expo worker tests remain regression entry points. Record local execution separately from GitHub CI and real-device acceptance.

## Changed files

| Area | Files |
| --- | --- |
| API/runtime | `server/groups.ts`, `server/app.ts`, `server/index.ts`, new `server/notification-settings.ts`, `server/jobs/chat-message-notifications.ts` |
| DB | The three migrations listed above; `supabase/management/migration-ledger.json` |
| Isolated DB coverage | New `supabase/tests/issue72_groups.test.sql`, `supabase/tests/issue72_notification_settings.test.sql`, `tests/test-issue72-integration.mjs` |
| API/worker regression | New `tests/test-notification-settings.ts`; `tests/test-groups.ts`, `tests/test-chat-message-notifications.ts`, `tests/test-chat-push-integration.mjs`, `tests/issue36-chat-push-guard.cjs`, `tests/test-member-free-review.mjs`, `tests/test-server-composition.ts` |
| Existing CI compatibility | `tests/test-signup-display-name-integration.mjs`, `tests/test-custom-free-timer-integration.mjs`, `scripts/db/provision-core.mjs`, `scripts/db/native-logins-core.mjs` |
| Test registration | `scripts/test-offline.mjs`, `scripts/test-db.mjs`, `.github/workflows/ci.yml` |
| Documentation | This file |

## Initial implementation verification (before pre-commit review)

Verified on the work branch with Node 24.15.0 / npm 11.12.1 on Windows. Changes remain uncommitted; the Git SHA in test reports identifies the main baseline, not the changed tree. `.runtime/issue72/source-manifest.json` records hashes of the changed tree. Logs in `.runtime/issue72/` are local evidence and are not committed.

| Check | Final result / evidence |
| --- | --- |
| TypeScript | `npm run typecheck`: passed; `typecheck.log` |
| Lint | `npm run lint`: passed with no warnings; `lint.log` |
| Offline suite | `npm test`: 490 passed, zero failed/skipped; `offline-final.log` |
| Targeted API/format/ledger suite | 57 passed; `targeted-final.log` |
| Existing DB suite | `npm run test:db`: 7/7 passed; `db.log` |
| Issue 72 full-ledger suite | 8 passed, including fresh and populated upgrade, >50-member counts, all three notification kinds, old/new validation parity, cancelled-work acknowledgements, unavailable storage and concurrent decisions; `integration-verified.log` |
| Signup/display names/privacy | Fresh rebuild: 52 passed (`signup-fresh-final.log`); populated upgrade: 52 passed (`signup-upgrade.log`). Both run the final feature migrations, retaining historical 40/41 assertions. The two scenarios were rerun separately using the test-name filter. |
| Timer HTTP | Historical fresh-39 and upgrade-38-to-39 plus abnormal-exit cleanup passed (`timer.log`); final fresh-current 44-migration case: 12 passed (`timer-current.log`). The current case was rerun after excluding the additive v2 RPC from the comparison of pre-existing definitions. |
| Bootstrap provisioning | `npm run test:provisioning`: 12 passed; `provisioning.log` |
| Native LOGIN/TLS/privileges | `npm run test:native-logins`: 13 passed; `native-logins-retry.log`. Initial concurrent local execution hit the existing 2-second connection timeout. Retry used IPv4-first localhost DNS and passed without changing production pool timeouts or weakening assertions. |
| Managed logout/worker delivery | 4 passed: parent plus free-end/member-free/chat fault cases, real isolated Auth/PostgREST/Express to mocked Expo; `worker-logout.log`. Run with `IMAHIMA_CURRENT_LOGOUT_WORKER_FAULTS_ONLY=1`; this is the current managed-logout regression profile, not the entire historical Push suite. |
| Web | `npm run build:web` passed using dummy configuration and `EXPO_NO_DOTENV=1`; expected static artifacts exist; the three server-only dummy secrets are absent from `dist`; `web-build.log` |
| Ledger/diff | 44 entries verified; original 41 SQL files and their ledger entries unchanged; `git diff --check` passed |

Initial test failures from missing VM mocks, old fixed migration assumptions and comparing independently evaluated `remaining_ms` values were corrected; final results above refer to the passing reruns. Additional Issue 72 coverage is registered in CI, but GitHub Actions itself has not run because no commit/Push/PR was made.

## Remaining limits

- No shared/production inventory, migration application, deployment or Push enablement was performed. Existing real data and operational permissions still need the approved rollout audit. Synthetic upgrade tests preserve 100-character legacy group names; actual legacy-name distribution is unconfirmed.
- Real device delivery/acceptance and frontend integration are not established by local mocked-Expo/DB success. Existing production Push restrictions remain in place.
- OFF does not revoke an already-issued authorization or provider submission. Already accepted pages can still be acknowledged as sent without retrying cancelled work.
- A pre-feature API can still read groups, but names over 30 are rejected on creation after migration. A new API/worker requires the ordered DB additions first. Keep the DB preference enforcement when rolling back an application.
- Bootstrap/native-login tools intentionally remain restricted to the old reviewed 41-entry checkpoint. Post-feature deployment/audit/rollback must follow a separately reviewed feature-migration procedure.

## Pre-commit self-review

Review baseline: latest `origin/main` is still `80488881874c6e266d3c4312c48b5b24adb505d1`; fetched without changing the work branch. All 27 changed/new files in the Changed files table were reviewed against Issue #72 and the notification policy, including the explicit no-revival requirement from the review request. No unrelated feature was found.

Findings and corrections:

1. **P1: OFF intervals were forgotten if no worker authorized during OFF.** Only the current boolean was stored; pre-OFF and OFF-time notifications could be sent after ON. Added per-kind persistent blocked-through times evaluated against original occurrence times. Defaults and the public three-boolean API remain unchanged. No notification-table scan or reversed lock order is added to settings updates. Existing generation, logout, recipient and expiration checks remain intact.
2. **P1 test gap: only already-cancelled rows were tested.** Previous tests always authorized while OFF and manually rearmed a cancelled reminder for a positive case. Added real emissions with no OFF-time authorization, OFF-time emission, failed-retry reclaim, independent kinds, idempotent ON, fresh short timers, uncommitted event transactions spanning ON, and delayed first reminder claims. The old implementation reproduced `free_end: pre-OFF work revived without an OFF-time authorization` (`.runtime/issue72-review/reproduction.log`). The positive concurrency case now creates an actual new timer/claim rather than reviving an old row. Test fixtures assert chat RPC success and run through its required service role, so empty loops/missing notifications cannot produce false success.
3. **P2: NUL in a new group-name PATCH could reach PostgreSQL and surface as an unavailable-service error.** Both create and rename now reject it at the HTTP boundary; tests verify 400 and no RPC execution.
4. **Documentation and evidence:** removed the former allowance for OFF-to-ON with no intermediate authorization. Updated the uncommitted settings migration and its canonical SHA-256/Git blob entry. The original 41 migration sources/ledger entries are preserved. No new feature or extra migration was added.

Review disposition by area:

| Files/area | Review outcome |
| --- | --- |
| API/runtime (5 files) | Seven backend items accounted for; auth-derived actors, malformed input, cache headers, partial settings updates, generic failure responses and old RPC contracts checked. Display-name backend already exists and was retained. |
| Migrations/ledger (4 files) | Group count query is page-bounded and set-based; creator+membership+archive checks remain in DB; code format and historical names preserved. Settings table has RLS and no client/service direct grants; new public RPCs are service-only with empty search path and postgres ownership in the isolated rebuild. Added cutoff fields stay private. Old authorizer signature/ACL and installation-first lock order retained. |
| DB tests (3 files) | Fresh rebuild and populated upgrade; original and strengthened preference semantics; three notification kinds and two-session ordering. Legacy 100-character names, >50-member counts, unauthorized RPC access, failure paths and actual notification existence checked. |
| API/worker tests (7 files) | New routes and v2 validation covered without removing legacy authorization checks. Mock updates match imports; routing payload/expiry assertions retained. Current managed-logout regression profile kept separate from the full historical suite. |
| Existing CI compatibility (4 files) | Historical signup/privacy assertions kept; only the additive v2 function excluded from pre-existing-definition comparison. Bootstrap/native-login remain explicitly pinned to the reviewed 41-entry boundary and reject a changed/post-feature checkpoint. |
| Test registration/CI (3 files) | New tests registered; DB cases deferred only to the required full-ledger CI step, not silently skipped. No production activation/deployment step added. |
| Documentation (1 file) | API, ordered rollout, old workers, rollback restrictions and local-vs-GitHub/device evidence reviewed and corrected. |

Review-time results (local evidence in `.runtime/issue72-review/`):

| Check | Result |
| --- | --- |
| Regression reproduction | Old behavior failed the pre-OFF revival assertion; `reproduction.log` |
| Full-ledger fresh/upgrade | 10 passed; `integration-final.log`. Negative cases first verify a valid current lease/eligibility, then verify refusal from preference history; source creation and late commit use the real RPCs. Includes simultaneous initial settings inserts and kind independence while another kind is OFF. |
| Offline regression | 490 passed, 0 failed/skipped/timeouts; `offline.log` |
| API/format/ledger | 57 passed, including NUL input and canonical hash checks; `targeted.log` |
| Current-schema timer HTTP | 12 passed; `timer.log` |
| Managed logout and all three worker fault profiles | 4 passed; `worker-logout.log`; real isolated Auth/PostgREST/Express and mocked Expo only |
| Typecheck/lint | Final exit-code checks in `typecheck-final.log` / `lint-final.log` |
| Final source/diff | 44 ledger entries verified; original 41 migration files and entries unchanged; `git diff --check`; changed-tree hashes in `source-manifest.json` |

The network interruption occurred after the test logs above recorded completion; the offline report was re-read and explicitly checked for timed-out files (zero). Final static checks were rerun after reconnecting. Prior implementation results above are historical evidence, not a substitute for testing the cutoff correction. Signup/device/bootstrap/Web checks not affected by the review correction were not rerun wholesale; their earlier results are listed separately above.

No unresolved commit-blocking defect remains after the passing review regressions. The work is ready for a commit from this self-review perspective, not for production activation: GitHub CI, real-device acceptance, actual shared/production inventory and separately approved rollout remain outstanding. Already-issued permission/provider submissions are not recallable. Cancellation history stays in the private settings store and must be retained on application rollback. Pending rows can remain physically pending until claimed/authorized, but they cannot regain send permission after ON.

No commit, Push, PR creation, shared/production DB operation or production Push enablement was performed.

## PR #73 P2 follow-up (uncommitted)

This section records the follow-up after the original implementation was committed as
`638e3ec` and PR #73 was opened. The earlier pre-commit review records above are historical.

- The notification-settings GET/PATCH routes now share the existing 20-second request
  deadline, including authentication, rate checks and RPC work. The deadline returns
  HTTP 503, `Cache-Control: no-store`, and `{ "error": "Notification settings unavailable" }`.
  Existing per-fetch Auth (5 seconds) and PostgREST (8 seconds) limits remain active.
- A deadline, connection loss or 503 after PATCH is an **unknown update outcome**,
  not proof of rollback. An upstream transaction may already have committed. The
  client must GET the settings again when connectivity recovers before presenting a
  confirmed value; if GET also fails, retain an unknown/unconfirmed state. Do not
  treat that GET as proof that the original PATCH failed: it is the current read
  snapshot, and an upstream transaction still in progress could commit afterward. Do not
  automatically invert the setting or replay a stale full settings object. A later
  explicit user choice is a new partial PATCH under the existing last-DB-write rule.
  Request cancellation does not revoke committed settings or issued delivery permission.
- Only valid authenticated PATCH requests consume the existing persisted rate limiter:
  30 per 60 seconds per user, shared across all three keys. The HMAC input is
  `notification-settings:patch:user:<authenticated user id>`, separate from create/join
  and all other operations. The existing group rate secret and service are reused.
  Excess requests return 429 with `Retry-After: 60`; limiter errors return the generic
  settings 503 without attempting a settings update. GET does not consume this limit.
  This limits settings-row writes, not authentication traffic or all DB load: the
  existing limiter itself still performs DB work for rejected attempts.
- No migration, event-time calculation, notification ACL or delivery lock ordering is
  changed. A short timer with missing current-period event history can conservatively
  be cancelled even if started after ON. Never substitute claim creation time: that
  would allow old OFF-time reminders to revive after a delayed poll. The new regression
  first proves a fresh short timer has a valid lease and is eligible with its event,
  deletes exactly that event in the isolated owner fixture, then verifies permanent
  cancellation. Ordinary active-period transitions generate the event transactionally;
  worker flags, preference OFF and absence of peers do not suppress that event.

### Read-only event-history check before any shared/production application

An operator must run the following SELECT in the separately approved preflight audit.
This report does not authorize application or repair. Check the event trigger is enabled
and inspect active timed periods for missing event history:

```sql
SELECT tgname, tgenabled
FROM pg_catalog.pg_trigger
WHERE tgrelid = 'public.profiles'::regclass
  AND tgname IN ('track_profile_free_period', 'enqueue_member_free_notifications')
  AND NOT tgisinternal;

SELECT count(*) AS active_timed_periods,
       count(*) FILTER (WHERE p.free_period_id IS NULL) AS missing_period_ids,
       count(*) FILTER (WHERE NOT EXISTS (
         SELECT 1 FROM public.member_free_events e
         WHERE e.actor_user_id = p.id AND e.actor_period_id = p.free_period_id
       )) AS missing_period_events
FROM public.profiles p
WHERE p.is_free IS TRUE AND p.free_until > now();
```

Expected: both triggers exist and are enabled for normal writes; both missing counts
are zero. A nonzero count requires investigation of migration-era data, privileged
cleanup/imports and trigger operation before rollout approval. No automatic backfill,
timestamp fabrication, event deletion or bypass of the cutoff is permitted by this
procedure. Record the finding and retain send denial where history is unavailable.
Any future retention job must preserve history needed by active periods and delivery
authorization. Actual shared/production counts remain unverified.

### Follow-up validation and limits

The added HTTP regressions cover rate exhaustion/reset and user/key independence,
GET bypass, limiter failure without writes, stalled auth/rate/update deadlines, actual
request disconnection propagating to the wrapped fetch, and GET reconciliation after
an upstream update committed before its response was lost. Full-ledger fresh/upgrade
tests also exercise the real existing rate-limiter RPC and missing-event cancellation.

| Follow-up check | Result / local evidence |
| --- | --- |
| Notification settings HTTP/service | 10 passed; `p2-targeted-final.log` |
| Settings + existing deadline/group/composition regressions | 44 passed; `p2-api-final.log` |
| Full offline suite | 499 passed, no failures/cancellations/skips; `p2-offline.log` |
| Full-ledger fresh + populated 41-to-44 upgrade | 12 passed; `p2-integration.log` |
| Existing DB suite | 7/7 passed; `p2-db.log` |
| Managed logout / three worker delivery fault profiles | 4 passed; `p2-worker.log`; real isolated Auth/PostgREST/Express and mocked Expo, with `IMAHIMA_CURRENT_LOGOUT_WORKER_FAULTS_ONLY=1` |
| Typecheck | Passed; `p2-typecheck-final.log` |
| Lint | Passed without warnings after combining duplicate test imports; `p2-lint-final.log` |
| Migration verification | All 44 sources and ledger unchanged from PR commit `638e3ec`; ledger verified |

Evidence above is under `.runtime/issue72-review/` and is not part of the source changes.
The initial typecheck exposed different local root/server Supabase SDK versions in a
new test. The test now explicitly exercises their shared runtime RPC boundary; no
production dependency or API type was weakened. The follow-up self-review checked
auth-derived rate keys, valid-PATCH-only counting, GET bypass, failure paths without
settings writes, late completions without duplicate responses, unchanged event-time
logic and original migration sources. No DB/RPC/RLS/GRANT changes are introduced.
All follow-up checks listed above passed. No unresolved commit-blocking issue was
found in the self-review. The work remains uncommitted for the requested review.

Real-device/provider delivery, frontend unknown-outcome UI and actual production
inventory/latency/load remain unverified. No commit, Push, PR update, shared/production
DB application, production Push enablement or merge is part of this follow-up.
