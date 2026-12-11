# Node.js API server

## 暇ON時のグループメンバー通知（member_free）

既存の `PUT /profiles/me/is-free` とtoggle RPCからの実効OFF→ONをDBトリガーで検出します。
`rooms` / `room_members` の共通所属者のうち、その時点で実効ONのユーザーだけを保存します。
本人・OFF・期限切れは除外し、複数roomにまたがる同じ受信者もイベントごとに1件です。
有効なONへの再ON・30分延長・OFFではイベントを作りません。期限切れ後の再ON、
短時間でのOFF→ONは新しいイベントです。toggleは従来どおり生のフラグを反転するため、
APIの再試行が必要な操作は明示的なPUTを推奨します。

### DB適用（事前承認を得た専用ローカルDBのみ）

既存12本の後に `supabase/migrations/20261112000000_member_free_notifications.sql` を適用します。
新規空DBでは全マイグレーションをファイル名昇順に適用してください。
Supabase Authのスキーマ・ロールとpg_cronの初期化が前提です。既存DBのresetは不要です。
本番・リモート接続や既存プロジェクトDBへの適用はこの検証手順の対象外です。

PowerShellで、接続先が作成済みの専用ローカルDBであることを確認してから実行します。
接続例のポート・DB名は自身の検証環境に合わせ、既存Supabaseのポートは指定しないでください。

```powershell
# 認証情報は履歴に直書きせず、必要ならpsqlのパスワードプロンプトを利用
$env:MEMBER_FREE_TEST_DB_URL = 'postgresql://postgres@127.0.0.1:55432/imahima_member_free_test'
psql -X --dbname=$env:MEMBER_FREE_TEST_DB_URL -v ON_ERROR_STOP=1 -1 -f supabase/migrations/20261112000000_member_free_notifications.sql
psql -X --dbname=$env:MEMBER_FREE_TEST_DB_URL -v ON_ERROR_STOP=1 -f supabase/tests/member_free_notifications.test.sql
```

SQLテストはトランザクション内でfixture作成・遷移・対象抽出・障害注入・lease・再試行・権限を確認し、
最後にROLLBACKします。`auth.users`の確認日時列に依存しません。
別接続による実並行テストも用意しています（psqlがPATH上に必要）。

```powershell
# 子psqlは非対話実行。必要な場合だけ環境変数のURLにローカル専用認証情報を設定する。
# loopbackホスト・imahima_*test*というDB名・空の通知イベントテーブルを必須とする。
npx tsx --test tests/test-member-free-concurrency.ts
```

接続先未指定では並行テストはskipします。既存の権限テスト・通知延長SQLテストも専用DBで回帰確認してください。
今回のマイグレーションは一度だけ適用する追加マイグレーションです（再実行による重複CREATEはエラー）。

### ジョブ起動とAPI確認

`server/.env` の `MEMBER_FREE_NOTIFICATIONS_ENABLED=true` で送信ジョブを有効化します。
既定は無効です。イベント作成はDBトリガーにより常時行われ、有効化後に有効な送信待ちを処理します。
既定の間隔は5秒、バッチ20件、lease120秒、最大試行3回です。
`MEMBER_FREE_NOTIFICATIONS_INTERVAL_MS` と `MEMBER_FREE_NOTIFICATIONS_MAX_ATTEMPTS` で調整できます。
プロセス終了時には終了前通知ジョブと両方の停止を待ちます。

```powershell
node --env-file=server/.env --import tsx server/index.ts
```

外部送信の前に、必ずローカルDBのSQLテストとモック単体テストを完了してください。
実送信には別途承認・Expo認証設定・受信端末のToken登録が必要です。
承認後のAPI確認では、ローカル専用ユーザーA/Bを同じroomへ追加し、Bを先にONにします。
AがOFFの状態から、Aの認証トークンで以下を送ります（本文から他人のIDを指定できません）。

```http
PUT /profiles/me/is-free
Authorization: Bearer <ローカル検証ユーザーAのアクセストークン>
Content-Type: application/json

{"is_free":true,"duration_minutes":30}
```

ジョブ無効のまま `member_free_events` と `member_free_notifications` にA→Bが1件できること、
再ONで増えないことを確認できます。有効化後はBの登録端末へ `member_free` / `eventId` / `notificationId`
付きで「〇〇さんが暇になりました！」を送ります。名前が空なら「メンバーが暇になりました！」です。
受信者抽出関数 `member_free_recipients(actor, room_ids)` は独立しており、将来のroom選択に利用できます。
現在のトリガーはroom_ids未指定で全所属roomを対象にします。

### 状態遷移・再試行・制約

- `profiles.free_period_id` はDBが管理するON期間識別子。延長時は維持し、OFF/期限切れ→ONで更新します。
  発信者・受信者それぞれの期間IDを保存し、別のON期間に古いイベントを送らないようにします。
- ON更新・イベント・受信者の保存は同一トランザクションです。保存エラーはON更新ごとロールバックします。
  Push処理は確定後に行うため、送信失敗でONを取り消しません。
- 送信待ちは `UNIQUE(event_id, recipient_user_id)` で重複排除。claimは `FOR UPDATE SKIP LOCKED` とlease tokenを使います。
  発信者/受信者の実効ON・同じON期間・共通roomをclaim時と送信直前に確認します。
- 受信者ごとに登録端末へ送信します。1件以上の受付成功は `sent` とし、残りの端末へ再送しません（既存A方式）。
  `accepted_count` と失敗分類の集計を保存します。端末単位の履歴は保存せず、レシート監視も対象外です。
- 受付0件で恒久失敗のみは `cancelled`。一時失敗/結果不明は `failed`、5秒から最大300秒の指数バックオフで再試行し、
  最大回数では `exhausted`。停止中のprocessingはlease切れ後に再取得します。
- 再検証と外部送信は別処理のため、その間のOFF/退会による競合は完全には排除できません。
  Expo受付後の停止・完了記録失敗・結果不明の再試行でも重複し得ます。`sent` は受付成功であり端末配信完了ではありません。
- ジョブ無効中のoutboxも蓄積します。履歴の保存期間・削除ジョブは未実装です。運用時は滞留・exhaustedを監視してください。
- フロントのONボタン・グループ選択・通知設定・通知タップ遷移は今回変更していません。

モック単体テスト（Supabase/Expoへの外部接続なし）：

```powershell
npx tsx --test tests/test-member-free-notifications.ts tests/test-push-notification-service.ts tests/test-free-end-notifications.ts tests/test-profile-toggle.ts tests/test-notifications.ts tests/test-extend-from-notification.ts tests/test-free-end-action.ts
npx tsc --noEmit
```

## Setup

Copy `.env.example` to `.env` and set the server-only Supabase values.

```powershell
Copy-Item server/.env.example server/.env
npm run server
```

Health check: `http://localhost:3000/api/health`

> **All routes are served under `/api`** (e.g. `/api/groups`, `/api/profiles/me/is-free`,
> `/api/device-recovery/...`). Paths written without the prefix elsewhere in this document are relative to `/api`;
> the old unprefixed paths were removed. See [docs/deployment.md](../docs/deployment.md).

`SUPABASE_SERVICE_ROLE_KEY` must only be used by this server. Never put it in the Expo app or commit it to Git.

## Run with Docker Compose

Create `server/.env` from the example and fill in the Supabase server credentials, then start the API:

```powershell
Copy-Item server/.env.example server/.env
docker compose up --build --renew-anon-volumes
```

The API listens on `http://localhost:3000`. Check `http://localhost:3000/api/health`. Compose passes `server/.env` to the container at runtime; the Docker build excludes local env files. Changes under `server/` restart the development server automatically.

The API container uses Node.js 22 to meet the Node.js engine requirement of the resolved Supabase client dependency.

## Toggle the current user's availability

The endpoint requires the existing `toggle_profile_is_free` function. The historical
`20261006000000_toggle_profile_is_free.sql` does not include the current live timer
semantics; do not replay it onto the live project. See the confirmed timer contract below.

```http
POST /profiles/me/is-free/toggle
Authorization: Bearer <Supabase access token>
```

The server validates the access token with Supabase Auth, derives the profile ID from the authenticated user, and returns the updated state:

```json
{ "is_free": true }
```

Run the endpoint tests without connecting to Supabase:

```powershell
npm run test:profile-toggle
```

## Set the current user's availability explicitly

Apply `supabase/migrations/20261104000000_profile_free_until.sql` to the Supabase project before using the endpoint. The function sets `profiles.is_free` explicitly and manages a timer via `free_until`.

The subsequent atomic setter migration is also required for unlimited ON and
preserved timers. In the merged migration history, group management keeps version
`20261111000000`; profile write restrictions use
`20261111000001_restrict_profile_client_writes.sql` to avoid a duplicate version.

```http
PUT /profiles/me/is-free
Authorization: ****** access token>
Content-Type: application/json

{ "is_free": true, "duration_minutes": 60 }
```

- 新規ONまたは期限切れ後の再ONで時間を指定すると、`free_until` が現在時刻+指定時間に設定される
- `duration_minutes` は整数1〜1440分（1分刻み）。省略または `null` はタイマーなしの無期限ON（`free_until: null`）になる。範囲外・小数・文字列・真偽値・配列・オブジェクトは400で拒否する（OFFや再ONでも入力検証を行う）
- 既に有効なON状態で再度ONを指定した場合、指定時間にかかわらず既存の `free_until` を維持する。無期限ONもそのまま維持する
- `is_free: false` を設定すると、`free_until` が `null` になる
- 有効判定は `is_free = true AND (free_until IS NULL OR free_until > now())`。期限切れの場合は `is_free: false` が返る

成功時のレスポンス:

```json
{ "is_free": true, "free_until": "2026-11-04T18:00:00.000Z" }
```

無期限ONの成功時は `{ "is_free": true, "free_until": null }` が返る。

Custom timer support requires the additive migration
`20261210000000_custom_free_timer.sql` after its ledger dependencies. Do not replay
historical migrations or apply to a shared database without deployment approval.
For an approved rollout, deploy the new API that maps extension-limit errors to
HTTP 409 / `free-timer-limit` first. Drain and stop every old API instance and
confirm none can serve requests before applying the migration. Keep the custom
duration feature unavailable until both the new API and database migration are
updated and verified together. Do not enable the new frontend options during
this intermediate state: the old DB rejects custom minutes, and an old API
against the new DB would misreport an extension-limit rejection as HTTP 500.
The RPC signatures, owners, execute grants, INVOKER mode and empty search paths
are preserved. `duration_minutes` remains an SQL `integer`; raw JSON input types
are validated at the HTTP API boundary. Client roles cannot execute these RPCs.

Both `POST /profiles/me/is-free/extend` and
`POST /profiles/me/is-free/extend-from-notification` add 30 minutes to the existing
deadline. After acquiring the profile row lock, each RPC captures one
`clock_timestamp()` and rejects a new deadline later than that time + 24 hours.
Exactly 24 hours is permitted. The limit concerns remaining time, not accumulated
time since ON. A rejection leaves the profile, notification claims and outbox
unchanged. Existing OFF/unlimited/expired guards and notification ownership,
sent-status, processing-retry and replay checks remain in effect.

Limit rejection (both endpoints):

```json
{ "error": "Cannot extend: remaining time would exceed 24 hours", "code": "free-timer-limit" }
```

HTTP status is **409**. This is terminal for the current action; do not retry it as
`notification-processing`. The existing extension client returns
`{ ok: false, reason: 'timer-limit' }`. The background task reports the limit in
Japanese and treats it as NoData. Other conflict and authentication handling is
unchanged.

Invalid duration returns **400** with
`{ "error": "duration_minutes must be an integer between 1 and 1440, or null" }`.
The intended frontend presets are 60, 120, unlimited (`null`), and custom minutes;
30 and 180 remain valid custom values. This change does not add screen controls.

End reminders now say `暇な時間がもうすぐ終了します。`, including for 1–5 minute
timers. The existing five-minute eligibility window, polling interval, leases,
retries, deduplication and controlled-test delivery policy are unchanged. Short
timers can expire between polls; delivery before expiration is not guaranteed.

短時間タイマーの終了通知は配信を保証しません。通知対象の確認は標準で60秒ごとのため、
特に1分タイマーでは、開始後の次の確認時にすでに期限切れとなり、通知が届かない場合があります。
ワーカーの停止・遅延でも同様です。自動OFFと期限を考慮した状態判定は通知の配信とは独立します。
今回、ポーリング間隔・通知対象判定・通知方式は変更していません。

## Explicit integration tests

`npm test` runs the offline tests. The integration commands below run on demand.

- `node --test tests/test-custom-free-timer-integration.mjs` creates two disposable
  local Supabase stacks (PG17/GoTrue/PostgREST). It applies all 39 migrations in
  the audited ledger order, and separately upgrades a populated 38-migration
  schema with only migration 39. The production Express entrypoint uses real
  Auth, PostgREST for setter/normal extension and the real live-session DB
  gateway for notification extension. All notification workers are disabled;
  outbound connections are restricted to the owned loopback gateway/DB relay.
  No `.env` or shared DB settings are loaded. Requires the local Docker images
  specified in `tests/helpers/issue36-stack.mjs`. Reports are saved under
  `.runtime/custom-free-timer/integration/`. This manual profile is registered
  separately from Offline CI; it does not send real Push notifications.

- `npm run test:integration:extend`: loads `.env.test` and requires the API on `localhost:3000`, Supabase
  app credentials (`EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`),
  `TEST_EMAIL`, `TEST_PASSWORD`, and `ALLOWED_TEST_EMAILS`. The test account must
  initially be OFF with `free_until: null`.
- `npm run test:integration:free-end` runs the three notification workers against
  a dedicated Docker stack with simulated Expo delivery.

`npm run test:login` uses a dedicated Docker stack and a test key to verify the
managed Auth and device recovery flow. `npm run test:persistence` still loads
`.env` and checks Supabase SDK session persistence independently.

## Group management MVP

Implementation uses existing `rooms`, `room_members`, and `profiles`. `users`,
availability mutations, timers, extensions, and push registration are unchanged.
The migration is **not applied automatically**. Review existing policies, grants,
role checks, dependent functions and external clients before applying
`supabase/migrations/20261111000000_group_management_mvp.sql` in a separate,
approved deployment. It requires the existing tables, profile columns and the
`rooms_room_key_unique` unique index/constraint described in the schema audit.

All endpoints require a Supabase Bearer token:

| Method | Path | Body / result |
| --- | --- | --- |
| POST | `/groups` | `{ "name": "Friends" }` -> 201 `{ group: { id, name }, invite_code }` |
| POST | `/groups/join` | `{ "invite_code": "..." }` -> 201, or 200 when already joined; `{ group }` |
| GET | `/groups` | `{ groups, next_offset }`; no invitation codes |
| GET | `/groups/:id/members` | `{ members: [{ id, username, is_free, free_until }], next_offset, evaluated_at }` |
| GET | `/groups/:id/invite-code` | `{ invite_code }`; current membership AND original MVP creator required |
| DELETE | `/groups/:id/members/me` | 204; repeat requests return 404 after membership is gone |

Lists accept `limit` (1..100, default 50) and `offset` (0..100000, default 0),
ordered by UUID. Offset pagination is intended for small groups; membership
changes between pages can shift results. It is not a snapshot cursor.
Invalid input/code returns 400, invalid auth 401, creator-only denial 403,
missing membership/room 404, missing profile 409, exhausted quota 429 with
`Retry-After: 60`, and unavailable dependencies 503. Responses are not cached.

Create and join each enforce a persistent 60-second quota of 5 requests/user and
30/IP, shared across API instances. Malformed code attempts count. Limiter
failure denies access. Set a stable `GROUP_RATE_SECRET` shared by instances;
otherwise the server service-role key is used as the HMAC key. Stored limiter
keys contain no raw IP or invitation. Expired limiter entries are pruned on use.
Express does not trust forwarded IP headers. Behind a proxy all requests can
share the proxy's quota; configure a validated proxy topology before changing
this behavior. Authentication happens before these quotas, so an edge limit is
also recommended for unauthenticated traffic.

New codes are 32 lowercase hexadecimal characters from UUIDv4 (122 random bits).
This deliberately favors stronger entropy over the earlier 10-character idea.
Existing mixed-case six-character keys remain case-sensitive and unchanged.
Only room-key unique collisions are retried, up to three attempts. Creation and
creator membership are one transaction. Do not automatically retry a timed-out
creation: the first request may already have committed; check the group list.

`mvp_created_by` and `mvp_archived_at` are nullable additions; no existing row is
backfilled. Last-member departure archives only a newly-created MVP room, retains
the room/key for future history, and rejects later joins. No room is deleted.
Legacy rooms have no known creator, so this API cannot recover their keys and
does not archive them. A creator who has left cannot retrieve the key; other
members can continue sharing an already-known code. No ownership transfer or
code rotation is included. Auth-account deletion can leave an empty room and
sets its creator reference to NULL; automatic cleanup is intentionally deferred.

The service role is server-only. Express checks membership before ID-scoped RPCs;
the RPC rechecks inside a room lock, including creator-only invitation retrieval.
Join and leave serialize on the room row. Direct anon/authenticated table grants
are revoked and service RPC execution is restricted to service_role. Table-level
REVOKE also removes corresponding column privileges. Inherited grants and
SECURITY DEFINER functions still need a predeployment audit; this
migration does not silently drop unknown functions or policies.

### Confirmed timer contract

The database owner confirmed: `set_profile_is_free` supports unlimited ON with a
NULL deadline and resets the deadline when turning expired availability back ON;
`extend_profile_is_free` extends only active timed ON by 30 minutes from its
existing deadline; `auto_expire_free_status` turns OFF at `free_until <= now()`
and clears the deadline. The live toggle sets a one-hour timer on ON and clears
the deadline on OFF. The merged tree includes versioned SQL for explicit ON/OFF,
extensions, and auto-expiry. The historical toggle caveat below still applies to
live deployments.

Member reads use `coalesce(is_free, false) AND
(free_until IS NULL OR free_until > now())`. They never invoke expiration,
extension, or mutation functions. NULL is_free is displayed as OFF. An expired
row still awaiting cleanup is displayed OFF without changing its stored values.
`evaluated_at` is the same transaction-start time used for the predicate, matching
the existing expiration contract. `statement_timestamp()` was replaced: in a
multi-statement/long transaction it advances while `now()` stays fixed. A new API
transaction reevaluates time; lock waits do not advance that transaction's epoch.

The temporary `GROUP_TIMER_POLICY`/`timerPolicyVerified` gate has been removed;
authorized member reads execute without an environment override. Missing RPCs,
DB outages and permission failures still return 503. Deploying the reviewed
group migration remains required; removing the gate does not install the RPC.

Historical drift: `20261006000000_toggle_profile_is_free.sql` only flips is_free
and leaves free_until untouched. It is not the current live toggle definition.
Do not replay that historical function onto the live DB. It has been left
unchanged. The explicit timer and Push SQL supplied by this PR can be tested
together with group management on an isolated fresh database. This does not
replace an audit of the actual live toggle, grants, policies, and jobs before
deployment.

The group migration revokes direct anon/authenticated access to rooms and
room_members; profile/device-token privileges and timer RPC privileges are not
changed. This can still affect an existing SECURITY INVOKER notification function
that reads rooms as an authenticated user. Audit actual owners, execute/table/
column grants, policies, triggers, and job roles before deployment using the
read-only `supabase/tests/group_timer_permissions_audit.sql`. SECURITY DEFINER
and service-role paths must also be checked with their actual execution role.
No production permission or Push end-to-end compatibility is claimed without
that audit; no timer/Push specification is changed to work around permissions.

### Local verification

HTTP tests do not use Supabase:

```powershell
node --import tsx --test tests/test-profile-toggle.ts tests/test-groups.ts
```

For a full-schema compatibility check, apply all repository migrations
to a dedicated local Supabase-compatible database and run
`supabase/tests/group_timer_notifications.test.sql` plus the profile permission
and notification SQL tests. Do not load the minimal fixture below on top of that
schema. The compatibility test runs as service_role and rolls its data back.

For group-only fixture verification, use an **empty isolated database only**.
Load, in order:

1. `supabase/tests/fixtures/group_mvp_schema.sql` (minimal test-only existing schema).
2. `supabase/migrations/20261111000000_group_management_mvp.sql`.
3. `supabase/tests/group_mvp.test.sql` (assertions roll back their data).
4. `supabase/tests/group_availability.test.sql` (expiry boundaries, NULL,
   expired/re-ON/extended states, transaction time and read-only invariants).

Use `psql -v ON_ERROR_STOP=1 -f <file>`. Do not load the fixture into a real
Supabase project. It is not a full schema backup and does not reproduce unknown
production policies, triggers, role checks, timer jobs, or Push behavior.
For concurrency tests, use the fixture/migration in a `postgres:16` container
named `imahima-group-mvp-verification`, with `--network none` and temporary data:

```powershell
node tests/test-group-db-concurrency.mjs
```

The script refuses an unexpected image or network, then verifies leave/join,
simultaneous departures, and shared quota races. Its own records are cleaned up.
An authenticated end-to-end test on a disposable Supabase instance with exact
live timer functions and notification jobs, plus a production policy/dependency
audit, remain release prerequisites. The fixture tests model confirmed output
states; they do not execute or replace the production timer functions.


### MVP controlled-test Push restriction

The normal logout client requires migration 37 (all prior migrations in ledger order). Auth normal success is the client completion evidence; the signed cleanup ack is not a DB assertion of Auth absence. Special automatic recovery endpoints are inactive by default. Dedicated verifier/recovery connections are still required for registration and ack; notification extension remains 503 if its dedicated connection is absent.

Until review finding #31 is resolved, names/body-bearing Push is restricted to operator-managed test destinations: explicitly set `PUSH_DELIVERY_MODE=controlled-test`, matching `PUSH_CONTROLLED_SUPABASE_URL`, and comma-separated SHA-256 token fingerprints in `PUSH_CONTROLLED_TOKEN_SHA256`. Never use third-party tokens. Missing/invalid settings block all normal Push. The production service defaults to combined Web/API mode and production-target delivery gates; it does not accept a controlled-test allowlist. A separate development API may run with `NODE_ENV=production` only when `IMAHIMA_SERVER_MODE=api-only` and `IMAHIMA_TARGET_ENV=development` both match the exact dev Supabase project; controlled-test sends also require an explicit allowlist and both Push stop/enable flags. Keep workers off until DB/version/config checks pass. See the authoritative MVP section of `docs/device-verifier-protocol.md` for deploy order and limitations.
