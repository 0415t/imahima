# Mobile Distribution Prep Implementation Plan

> **For agentic workers:** Execute this plan inline with TDD. Do not commit or publish.

**Goal:** Prepare local development API auth inputs, fail-closed A-1 Push control, and production-connected Android APK/iOS store builds.

**Architecture:** Preserve the shared authorized sender and existing production profile. Add one explicit production policy gate with a default-on emergency stop, and one internal APK profile inheriting production variables for Android distribution. Reuse the prior ignored local API env; never use production DB credentials for development.

**Tech Stack:** Node.js 24, TypeScript, Expo SDK 57, EAS CLI, node-postgres.

**Spec:** User request in this conversation; repo `docs/mobile-development.md` and `docs/device-verifier-protocol.md`.

## Global Constraints

- Use branch `feat/mobile-distribution-prep` from latest `origin/main`.
- Do not write to DB, change roles/migrations/Railway, send Push, build, test physical devices, commit, or publish.
- Do not print or commit secrets; preserve native production Push disabled.
- Keep all three workers on the same send gate.

## Review Focus

- Missing, malformed, or production-disabled Push settings must deny all sends; cover default-off and emergency stop.
- All notification kinds must use the same gate; test before any network request.
- The APK profile must resolve to production settings without enabling development LAN allowances.
- Do not confuse credentials from the production-only secret store with development credentials.

---

### Task 1: Push delivery gate

**Files:** `tests/test-push-notification-service.ts`, `server/services/notification-delivery.ts`.

- [ ] Add failing tests for production default denial, explicit production opt-in, emergency stop, and each of the three notification kinds.
- [ ] Run focused test and observe expected failure.
- [ ] Implement minimal shared fail-closed policy while preserving controlled-test mode.
- [ ] Run focused tests.

### Task 2: Production APK profile

**Files:** `verification/mobile-build/config.test.cjs`, `eas.json`, `scripts/mobile-build-config.cjs`.

- [ ] Test production-apk profile mapping and production-only native manifest settings.
- [ ] Observe test failure.
- [ ] Add profile inheriting production with internal APK output and allow only this profile to map to production.
- [ ] Run focused config/runtime tests.

### Task 3: Development API credentials and CA

**Files:** ignored `.env.api.local` and `.runtime/dev-supabase-db-ca.crt` only.

- [ ] Reuse the existing dev API env and inspect only variable presence.
- [ ] Acquire public Supabase CA from the official source; generate only the permitted dev Challenge secret if missing.
- [ ] Do not reset LOGIN passwords. If absent, leave LOGIN URLs unconfigured and report manual action.
- [ ] Direct PostgreSQL TLS/role connection test only if existing development LOGIN credentials are available.

### Task 4: Verification and reviews

**Files:** none expected beyond above.

- [ ] Run focused notification/mobile tests, typecheck, and lint.
- [ ] Review the complete branch diff independently and run the Codex Security diff audit.
- [ ] Report any unavailable live verification honestly. Leave branch uncommitted.
