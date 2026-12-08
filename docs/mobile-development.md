# Phase 1: Android / iOS Development Build preparation

This document prepares existing infrastructure; it does not authorize builds, DB connections or external changes. Phase 1 does not send Push, enable workers or relax production Push denial. Commands labelled manual/future require separate execution approval. All credentials below are names/placeholders, never actual values.

## Isolation and existing assets

- Worktree: C:/Users/User/workspace/imahima-mobile-build; branch: chore/mobile-build-prep.
- Base: main 4ad19227bfd1b5467bc5370797bf01811da3dd02 (fetched 2026-12-08).
- Original checkout: feat/figma-account, PR #81 head f2dc408 when inspected. Never switch/stash/reset it.
- Reuse EAS 10t/imahima, projectId 8e009043-58ec-4410-8ade-d3ab89d74eed, Android com.imahima.app, iOS com.fit.imahima.app, SDK57 and modules/device-key.
- Same application IDs mean development/release installs may replace each other and share or encounter retained device state. Do not uninstall/reset signed-in devices to work around key/session errors. Use managed test devices; diagnose/fence the exact old binding before any cleanup.
- Installed dependencies belong to this worktree. No env or node_modules from PR #81 is copied/shared.

## EAS environment contract

| Profile | EAS environment | IMAHIMA_APP_ENV | Supabase | API | Native policy |
| --- | --- | --- | --- | --- | --- |
| development | development | development | wkghgmjennvlcrnuthtd | configurable private IPv4 LAN origin, HTTP or HTTPS | LAN permission; Android HTTP allowed |
| preview | preview | preview | wkghgmjennvlcrnuthtd | private IPv4 LAN origin, HTTPS only | internal release-mode test; no development exceptions |
| production | production | production | ogfsjaisbhyeogsubtdr | existing production Railway HTTPS origin | no development exceptions |

Preview is reserved, not ready for use: no preview variables are registered, and a device-trusted local HTTPS endpoint is not supplied by Phase 1. Do not point preview at production to bypass missing dev setup. Do not use preview for HTTP LAN testing.

app.config.js validates explicit native targets. Missing values, unknown/mismatched profile, wrong project origin, server key, invalid URL, userinfo/query/fragment and unexpected API path fail with variable names only. API accepts root or /api (trailing slash allowed); lib/api-base.ts already appends /api exactly once. It remains unchanged. Development/preview allow RFC1918 IPv4 only (10/8, 172.16/12, 192.168/16); localhost, public hosts, .local names and IPv6 are deliberately unsupported in this phase. The development-only HTTP exception also permits Bearer-authenticated API requests and is a temporary risk acceptance, not transport security. Use it only on a trusted LAN with the development Supabase project, dedicated test accounts and synthetic data. Never distribute an HTTP-enabled development build to friends or other external testers. Private IPv4 validation does not authenticate the server or prevent on-path interception/spoofing; credentials and API traffic can be observed or modified on an untrusted or compromised LAN. Preview remains HTTPS-only and production remains restricted to the configured production HTTPS origin. Set the current PC address outside source control. HTTPS for the complete development API is tracked as follow-up work.

Publishable sb_publishable_* keys are opaque: the guard cannot prove their project pairing. Legacy JWT keys must claim anon and the matching ref, but this is configuration checking, not cryptographic JWT verification. Obtain the correct public key from the selected project's settings. Secret/service-role keys must never be EXPO_PUBLIC_*.

Unmarked local Web export keeps existing behavior. EAS builds/profile markers require an explicit target; they cannot silently fall back to unmarked mode. Plain local CLI commands must set IMAHIMA_APP_ENV=development via the selected .env.local. The build guard alone cannot bind app-config evaluation to Metro's later values. Marked native configs now record only the three validated PUBLIC client values in extra.mobileBuildSettings. lib/native-environment.ts compares that snapshot with the bundle's public values before creating a Supabase client or using an API origin. Supabase, API normalization and logout storage/recovery issuer share its frozen result; no independent native reads remain. Missing metadata/values or any mismatch throws a value-free error without a raw-env fallback. Web's platform-specific clients keep their existing behavior.

SDK57's installed Babel plugin references expo/virtual/env in development and inlines literals in release. Both paths are covered with the real installed transform in offline tests. After changing local settings, reload the app with a refreshed manifest/bundle; stale combinations deliberately stop. This is configuration consistency checking, not native-binary environment attestation: Constants.expoConfig can come from Metro or an update, and manifest plus bundle are not independent cryptographic trust anchors. A consistently changed manifest/bundle still relies on app.config.js validation and trusted build/development operators. Arbitrary malicious code/config, opaque key/project pairing, and actual server identity are outside this check. Do not interpret it as authorization to connect a production binary to a development server.

## External EAS changes: pending, NOT executed

Use existing project Environment variables UI at https://expo.dev/accounts/10t/projects/imahima/environment-variables. Review environment badges, then set the following after approval. Avoid CLI commands containing secret values in process arguments/history. Public client values must be available during local config evaluation and bundling (plain text or sensitive, not secret).

| Variable | development | preview | production |
| --- | --- | --- | --- |
| EXPO_PUBLIC_SUPABASE_URL | https://wkghgmjennvlcrnuthtd.supabase.co | same dev origin | https://ogfsjaisbhyeogsubtdr.supabase.co |
| EXPO_PUBLIC_SUPABASE_ANON_KEY | matching dev PUBLIC key | matching dev PUBLIC key | matching production PUBLIC key |
| EXPO_PUBLIC_API_URL | http://<PC_PRIVATE_IPV4>:3000 | device-trusted HTTPS private IPv4 origin, or leave unavailable | https://dynamic-trust-production-98aaf997.up.railway.app |
| GOOGLE_SERVICES_JSON | reuse existing Android file setting | confirm matching existing Firebase app/file | confirm matching existing Firebase app/file |

IMAHIMA_APP_ENV is pinned by eas.json env per profile. Do not override it in remote/account/local configuration. Audit account-level duplicates before execution. The observed EAS production Supabase origin was DEV, so update URL and public key together before any production native build. This does not change the existing Railway environment. API URL is embedded at bundle time; rebuilding/restarting Metro with a fresh bundle is required after changes, and native policy changes require a new binary. Changing the remote env does not repair an installed binary.

## Local API and Metro: manual preparation

Use native Node from the repository root, with Node 24.15.0/npm 11.12.1. Existing Docker Compose publishes 3000:3000, but server/Dockerfile uses Node22 and the historical server-only package layout. It is not verified against today's root imports. Do not treat the Compose path as ready or rewrite it in Phase 1; use the root npm/Node API path. If Docker is later required, review its context/dependencies first. Docker needs HOST=0.0.0.0 inside the container, not a host LAN IP.

1. Choose a trusted Windows Private network; disable client/AP isolation on the test Wi-Fi if necessary. Find the PC's current private IPv4 with Get-NetIPConfiguration. Do not select VPN/WSL/virtual adapter addresses.
2. Create a NEW .env.local by selecting public fields from .env.mobile.example. Fill the dev public key and http://<PC_PRIVATE_IPV4>:3000. Never bulk-copy .env containing server/admin/test account secrets. Keep .env.local ignored; changing this file does not populate EAS cloud settings.
3. Prepare a separate ignored .env.api.local with DEV-only server credentials and HOST=<PC_PRIVATE_IPV4>, PORT=3000. Its native DB settings must be verified as described below before login/logout testing. No production values are reused. Keep all worker flags false.
4. Future API launch from this worktree: node --env-file=.env.api.local --import tsx server/index.ts. dotenv/config also loads .env by default; keep this isolated tree free of a conflicting .env. The source uses HOST when provided; PORT defaults to 3000. API startup itself is NOT a complete dedicated DB privilege check.
5. Future Metro launch from this worktree: npx expo start --dev-client --lan. Metro normally uses port 8081 (verify its actual output). Do not use --tunnel. Metro transports JS/assets; Express on 3000 transports API calls. Configuring one never exposes the other.
6. Future health checks: on PC Invoke-RestMethod http://<PC_PRIVATE_IPV4>:3000/api/health; on the managed phone browse the same URL. Then verify in-app authenticated calls; browser health alone does not prove native transport permission, token registration or DB grants. Binding to LAN means localhost health may not work.

Windows Firewall must NOT be changed automatically. If inbound is blocked, first check the existing node.exe rules. A future administrator may add narrowly scoped Private/LocalSubnet rules for the confirmed node.exe path and ports. Example (manual only, after approval; choose a unique name and actual executable path):

~~~powershell
$nodePath = (Get-Command node.exe).Source
New-NetFirewallRule -DisplayName 'imahima dev API LAN' -Direction Inbound -Action Allow -Profile Private -RemoteAddress LocalSubnet -Protocol TCP -LocalPort 3000 -Program $nodePath
New-NetFirewallRule -DisplayName 'imahima dev Metro LAN' -Direction Inbound -Action Allow -Profile Private -RemoteAddress LocalSubnet -Protocol TCP -LocalPort 8081 -Program $nodePath
~~~

Do not open Public profile, router port forwarding or a public API tunnel. Remove only the specifically created rule when no longer needed; never reset firewall rules globally.

## Native transport policy

plugins/with-development-lan.cjs is applied only for explicit native targets. Development permits Android cleartext and sets iOS NSAllowsLocalNetworking plus NSLocalNetworkUsageDescription. NSAllowsArbitraryLoads remains false. Preview/production set Android cleartext=false, iOS local networking=false and remove the development usage text/ATS exception domains, including stale inputs. No custom certificate trust bypass is introduced. The plugin owns the complete ATS policy; future legitimate exceptions require reviewing this policy, not silently appending a second plugin.

ATS and iOS local-network privacy consent are separate. Accept the local network prompt for the development app; if denied, review Settings > Privacy & Security > Local Network. Numeric IPv4 access does not require Bonjour discovery entries. iOS LAN access remains UNVERIFIED on physical devices. After frontend completion and separate build/device approval, verify only:

- The generated Development Build Info.plist/ATS contains the intended local-networking entries and no arbitrary-load exception; check numeric private IPv4 HTTP on each supported iOS version (including iOS17+). Do not assume the flag alone proves transport permission.
- Local Network consent on first launch, denial, and re-enabling in Settings; both API :3000 and the actual Metro port must be reachable on the same LAN.
- Cold launch/full reload with matching settings succeeds; stale manifest/bundle combinations stop before auth/API calls, without displaying keys or URLs.
- Preview/production generated settings contain no development exceptions. Device testing must confirm the intended restriction rather than infer it from JavaScript tests.

JS/plugin/Babel tests do not establish generated binary or OS behavior. Android emulator reachability is not evidence for physical devices. The development HTTP exception carries session-bearing API traffic without TLS; restrict use to the approved trusted LAN, development Supabase, dedicated test accounts and synthetic data. Do not distribute this build outside the development team.

### Follow-up: HTTPS for the complete development API

Replace the temporary development LAN HTTP exception with a device-trusted HTTPS endpoint for the entire API, including ordinary authenticated requests and device-recovery requests. Configure and verify certificate trust on managed Android and iOS test devices without disabling TLS validation. Until that work is complete, keep Preview and production HTTPS-only and do not distribute HTTP-enabled development builds to friends or external testers.

## Development native authentication: pending DB/operator work

No Supabase connection, migration, role creation or permission change was performed in Phase 1. Existing local env did not contain dedicated DB URLs or Challenge secret; that does not establish that roles are absent from dev DB.

Required server-only settings (keep in ignored .env.api.local / operator secret store):

| Name | Required development value/verification |
| --- | --- |
| SUPABASE_URL | exact dev origin, also match client config |
| SUPABASE_SERVICE_ROLE_KEY | DEV project server key; never in Expo/client env |
| DEVICE_VERIFIER_DATABASE_URL | DEV Session pooler :5432, verifier LOGIN, postgres DB, sslmode=verify-full, sslrootcert=<absolute DEV CA path> |
| DEVICE_RECOVERY_DATABASE_URL | same DEV pooler and project, separate recovery LOGIN and password, verified TLS |
| DEVICE_RECOVERY_CHALLENGE_SECRET | dedicated development 64-hex secret; reuse if already present, never production secret |
| HOST / PORT | selected PC LAN IPv4 / 3000 |
| FREE_END_NOTIFICATIONS_ENABLED | false |
| MEMBER_FREE_NOTIFICATIONS_ENABLED | false |
| CHAT_MESSAGE_NOTIFICATIONS_ENABLED | false |

Reuse existing DEV credentials if present and valid. Do not regenerate merely because they are not in this worktree. Windows connection URL CA paths must be absolute and URL-encoded correctly. Use the dev project's CA chain, valid hostname and Session pooler, not transaction pooler :6543. Never use rejectUnauthorized=false or NODE_TLS_REJECT_UNAUTHORIZED=0. Server Pool is lazy; a healthy HTTP response alone cannot prove both dedicated connections.

Reference role names: imahima_device_api_login -> imahima_device_verifier, and imahima_logout_recovery_api_login -> imahima_logout_recovery_verifier. Dedicated LOGINs must be NOINHERIT/NOSUPERUSER/NOCREATEDB/NOCREATEROLE/NOREPLICATION/NOBYPASSRLS with only the corresponding constrained role membership (PG17 membership SET true, INHERIT/ADMIN false). No direct grants to raw Auth/Push tables, no broad service-role token reads, no additional unrelated memberships. Runtime code uses the dedicated roles and verifies live Auth sessions.

Future operator sequence, subject to separate DB approval:

1. Read-only audit the existing DEV project identity, PG version, migration history, required objects/ACLs, existing LOGINs, legacy registrations and session state. Use ledger order, not filename sorting; inspect supabase/management/migration-ledger.json via scripts/db/ledger.mjs. Record exact missing suffix and data-impact assessment. Never replay applied migrations or repoint initial provisioning at populated dev DB.
2. Review required foundation/RPC/verifier/recovery/delivery/session/ack migrations (24 onward) and current notification-settings/group/chat follow-ups against the ledger. The current checkout includes 44 migrations. Production's Dec5 snapshot had 41 applied and the final three pending; that says nothing about DEV. Audit current DEV rather than assuming parity.
3. If missing, prepare a separately reviewed dev-targeted migration/LOGIN change with rollback/backup and traffic pause. Existing scripts/db/provision.mjs, native-logins.mjs, native-login-settings.mjs and incremental runner are production-bound; do not edit their target checks or pass dev credentials to them. A dev-safe execution procedure is still required before applying anything.
4. Independently connect with each DEV LOGIN over verified TLS, inspect session_user/current_user and ssl status, and use the existing verifyLoginConnections/expected privilege contracts as the review checklist. Verify exact role membership, SET ROLE and positive/negative EXECUTE permissions. Existing native-logins.mjs verify-runtime intentionally rejects DEV; it is not the dev startup command. Do not run mutation RPCs as a read-only check.
5. Only after identity/TLS/grants checks pass start the LAN API with selected DEV settings. Probe health and unauthenticated rejection, then perform signed device enrollment/login/logout in the separately approved device phase. Until then native auth readiness remains unverified.

Key creation precedes sign-in; existing session with missing/unusable hardware key deliberately blocks. Push permission is not required to create the key/enroll the installation. Generation/token registration additionally requires an Expo token. Web continues using its existing platform-specific flow. Production DB values and /tmp production CA path must not be copied into Windows development settings.

## Android / iOS build readiness (no builds run)

| Item | Existing evidence | Remaining verification / future manual action |
| --- | --- | --- |
| Android EAS | development INTERNAL successes Oct16 and Nov10 | latest code + native module not yet compiled |
| Android keystore | previous signed builds | inspect existing EAS credential binding; reuse, never regenerate automatically |
| Firebase | google-services.json matches com.imahima.app; EAS development file variable existed | confirm existing file available in this isolated tree/EAS; compare project/app identifiers without printing file content |
| FCM v1 | prior Android real-device receipt | verify current Firebase service-account status/permissions and EAS Push credential binding; app google-services.json is NOT the FCM server private key |
| iOS EAS | production STORE builds 1/2/3 Oct20; TestFlight/receipt recorded | existing App Store profile does not establish ad hoc device distribution readiness |
| Apple Developer | prior signed iOS builds | verify active team/membership, existing distribution certificate and private-key availability |
| iOS provisioning | prior STORE build success | inspect development internal/ad hoc profile and UDIDs. Device enrollment/profile change requires separate authorization; do not silently generate/revoke |
| APNs | prior iOS real-device receipt | verify existing APNs key remains active and matches team/bundle EAS settings |
| Native key module | modules/device-key implements apple/android | compile and verify real hardware later; iOS Secure Enclave, Android TEE/StrongBox/secure hardware required. Simulator/software-only keys cannot establish readiness |

Android local module uses expo-module-gradle-plugin and existing ExpoModulesCore; iOS podspec uses ExpoModulesCore, Swift5.9 and iOS16.4 floor, with Security/CryptoKit imports in Swift. Expo SDK57's own minimums also apply. Do not change versions or add native dependencies before a real compiler identifies a concrete incompatibility. Both physical devices and current native autolinking remain unverified.

After separate build/credential approval: confirm EAS development variables, app identifiers, existing signing assets, and iOS registered test device first; run development Android/iOS builds using existing EAS profiles. Install Android APK from internal distribution and iOS ad hoc build only on registered devices, then open the LAN Metro URL in the development client. Development builds are not TestFlight distribution. Do not publish install links/tokens. Sharing existing IDs prevents side-by-side isolation; test device lifecycle must be managed.

## Phase 2 controlled Push preparation (all OFF in Phase 1)

Only managed Android/iOS physical devices and synthetic accounts on the DEV project qualify. Never use a public deployment for this exception. server/services/notification-delivery.ts continues denying production even if allowlist settings are copied.

| Setting | Phase 2 requirement |
| --- | --- |
| NODE_ENV | non-production on local API; this does not enable sending by itself |
| PUSH_DELIVERY_MODE | controlled-test |
| PUSH_CONTROLLED_SUPABASE_URL | https://wkghgmjennvlcrnuthtd.supabase.co, match server origin |
| PUSH_CONTROLLED_TOKEN_SHA256 | comma-separated lowercase SHA-256 of exact managed Expo token strings; operator-controlled, not client supplied |
| EXPO_ACCESS_TOKEN | server-only if Expo project's enhanced Push security requires it; verify project requirement first |
| worker flags | enable only the worker under test, after auth/fence/recipient checks; otherwise false |

Hash tokens privately using the existing operator tooling or Node crypto; do not print/store raw tokens in chat, Issues or tracked files. A token hash allowlist is destination restriction, not ownership proof. Recheck after reinstall/token change; do not reuse stale token assumptions. Default worker polling: free-end 60000ms, member-free 5000ms, chat 5000ms; inspect each parser/options before enabling. DB events/outbox can be created independently of flags; blocked jobs may be cancelled, so create fresh synthetic test events when sending becomes authorized instead of expecting replay.

Phase 2 gates: DEV schema/roles/TLS verified; both native modules compile; managed devices connect to API and Metro; signed auth/enrollment/logout works; new Expo tokens registered to exact sessions; current FCM/APNs/Expo security credentials confirmed; allowlist prepared privately; explicit sending approval. Then test free-end, member-free and chat separately, including foreground/background/cold launch, denied permission, logout/account switch, token replacement and duplicate extension. Notification navigation and production ownership are separate future implementations; do not add them here.

## Offline verification and PR #81 integration

npm test runs verification/mobile-build/config.test.cjs and the unchanged existing offline runner. npm run test:mobile-config runs the config and native runtime/Metro-transform tests. npm run typecheck and npm run lint check the independent tree. These commands do not prove real DB/native/signing/network/Push behavior. No native build, Web export, DB test or device test is required/executed in Phase 1.

No files modified here overlap the inspected 46-file PR #81 set. package.json changes only test scripts; package-lock/dependencies unchanged. Recheck the PR file list before integration, and retain the new test script when combining its test-runner changes. Do not merge/cherry-pick PR work into the original checkout during this phase. Final frontend/native E2E waits for PR #81 completion.

## References

- [SDK57 app configuration](https://docs.expo.dev/versions/v57.0.0/config/app/), [SDK57 DevClient](https://docs.expo.dev/versions/v57.0.0/sdk/dev-client/)
- [EAS environments](https://docs.expo.dev/eas/environment-variables/), [internal distribution](https://docs.expo.dev/build/internal-distribution/), [FCM credentials](https://docs.expo.dev/push-notifications/fcm-credentials/)
- [Android network security](https://developer.android.com/privacy-and-security/security-config), [Apple local ATS](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking)
- [Existing deployment](deployment.md), [native LOGIN setup](native-login-setup.md), [device verifier](device-verifier-protocol.md), [recorded historical receipt](../progress.md), [isolated integration evidence](testing/issue60-logout-integration.md)
