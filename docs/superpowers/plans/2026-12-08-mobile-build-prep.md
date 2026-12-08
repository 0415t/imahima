# Mobile Build Phase 1 Implementation Plan

> Execute inline using superpowers:executing-plans. User authorizes implementation and final self-review; do not commit, publish, build, connect to DB or change external settings.

**Goal:** Prepare existing infrastructure for Android/iOS development builds and later controlled Push tests.
**Architecture:** Keep Web/runtime auth/notification code untouched. Validate native build inputs in app.config.js using a small CommonJS helper; apply LAN permissions with a local Expo config plugin only for development. Explicit EAS environment/profile mapping prevents accidental cross-environment builds.
**Tech Stack:** Expo SDK 57, Node built-in test runner, existing Expo config plugins.
**Spec:** User Phase 1 specification in this conversation; approved decisions are binding.

## Global Constraints
- Base 4ad19227bfd1b5467bc5370797bf01811da3dd02; isolated chore/mobile-build-prep.
- Preserve IDs, EAS project, signing assets, production Push denial, runtime API normalization.
- No external writes, DB connections, builds, credentials generation, commits, pushes.
- Original PR #81 tree remains untouched. Its scripts/test-offline.mjs overlap must be deferred, so new tests run separately; integration instructions belong in docs.
- Native config helper validates only when an explicit environment/profile/build marker is present. Existing unmarked Web config remains compatible.

## Design and alternatives
Use the existing app.config.js rather than new app variants or a new config dependency. Add no production runtime behavior. Development allows a private RFC1918 IPv4 API origin with configurable port and /api suffix; production requires the exact existing Railway origin and production Supabase. Preview is reserved for internal release-mode testing against development Supabase with HTTPS LAN API, so it cannot inherit development HTTP permissions. No new HTTPS server is implemented. A separate app ID would simplify side-by-side installs but invalidate existing Firebase/signing bindings; retain IDs and document replacement behavior.

## Review Focus
- Wrong Supabase/key/API combination must fail without printing values.
- Native EAS builds cannot silently fall back to unmarked Web mode.
- Production and preview never inherit LAN/HTTP permissions.
- Existing Expo plugins, IDs, Firebase path overrides remain intact.
- Test fixtures never read existing env or connect to network/DB.

## Task 1: Validate environment and profile inputs (TDD)
Files: verification/mobile-build/config.test.cjs (new); scripts/mobile-build-config.cjs (new); app.config.js; eas.json.
- [x] Run clean baseline npm test, typecheck and lint with isolated dependencies.
- [x] Write tests invoking app.config.js with controlled env for development/preview/production, missing settings, wrong project/host/key, malformed URLs and EAS profile mismatch; verify assertion failures against old behavior.
- [x] Implement configureMobileBuild(config, env) with value-free errors and explicit profile mapping.
- [x] Run new tests; preserve Firebase path override and unrelated app fields.

## Task 2: Development-only native LAN policy (TDD)
Files: plugins/with-development-lan.cjs (new); verification/mobile-build/config.test.cjs.
- [x] Add tests evaluating real config/plugin mods for development vs preview/production, proving Android cleartext and iOS local networking permission boundaries.
- [x] Implement Expo manifest/Info.plist mods using existing expo/config-plugins. No new dependency.
- [x] Verify production strips/rejects preexisting development permission contamination.

## Task 3: Operational preparation and final verification
Files: docs/mobile-development.md (new), .env.mobile.example (new), docs/superpowers/plans/2026-12-08-mobile-build-prep.md.
- [x] Document EAS variable change matrix, LAN/API vs Metro, Windows firewall commands as manual only, credentials reuse and both device build checklists.
- [x] Document development-specific native DB roles/TLS/secrets and authorization boundaries; existing production-only provisioning tools must not target dev.
- [x] Document controlled Push settings with all workers off, manual external actions and Phase 2 gates.
- [x] Run full offline suite, targeted config tests, typecheck, lint; inspect resolved Expo config without env secrets or native build.
- [x] Review final working-tree diff and run codex-security:security-diff-scan locally. Save coverage/results; disclose anything unavailable.

## Execution record
- Worktree created; original tree clean at inspection, on PR #81 head f2dc408.
- Main AGENTS.md contains stale SDK54 link (redirects to latest); user requires SDK57 and package uses 57. Read both and implement against exact SDK57 docs. Do not alter AGENTS.md.
- Ruling: no edits to scripts/test-offline.mjs because user requires overlapping PR #81 edits to be deferred; run the new test file explicitly and record follow-up registration.
- Ruling: keep preview HTTP disabled; trusted local HTTPS is required before preview can be used. Phase 1 development builds do not depend on preview.

- Ruling: place config tests under verification/mobile-build and integrate via package.json test command; strict tests/ registration stays unchanged and PR #81 scripts/test-offline.mjs is untouched.

- Task 1: config validation RED 6 failures / 1 existing behavior pass ? GREEN 7/7.
- Baseline: 493 assertions passed; test-timeouts.ts process exited 3221226505 before assertions. Single-file rerun 12/12 passed; cause of Windows process crash undetermined. PowerShell 5 JSON display also failed; use Node JSON parsing for reports.

- Task 2: LAN policy test RED missing plugin ? GREEN; actual registered Expo mods evaluated in introspection mode without native writes, 9/9 config tests pass.
- Final review: independent reviewer found no Critical/Important issues. Corrected unreadable permission-purpose copy; added actual registered-mod introspection coverage.
- Task 3 verification results and security coverage are reported in the final response / managed scan artifacts; no commits made.
