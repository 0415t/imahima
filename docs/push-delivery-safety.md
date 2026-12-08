# Push delivery safety for initial distribution

The production delivery gate is closed unless all of these runtime settings are explicit and valid:

- `NODE_ENV=production`
- `PUSH_DELIVERY_MODE=production`
- `PUSH_PRODUCTION_ENABLED=true`
- `PUSH_EMERGENCY_STOP=false`
- `SUPABASE_URL` and `PUSH_PRODUCTION_SUPABASE_URL` are matching HTTPS origins

Missing, malformed, or mismatched settings deny delivery. The emergency stop is fail-closed: set `PUSH_EMERGENCY_STOP=true` (or remove it) to block subsequent recipient checks. The gate is shared by the free-end, member-free, and chat-message workers. An environment change on Railway requires its normal process replacement to reach the running process; a request already accepted by Expo cannot be recalled.

Production Push remains disabled. Do not set the enable flag or clear the emergency stop as part of the initial app distribution. Worker enable flags should also remain `false` until a separate production rollout is approved.

The existing `controlled-test` mode is limited to `NODE_ENV=development` with the exact development Supabase origin and SHA-256 token allowlist. Automated integration tests may use `NODE_ENV=test` only with a matching HTTP loopback Supabase URL. Missing, staging, production, or remote test origins are denied.

## Existing safeguards and deferred risks

All three workers use the shared authorized sender, which obtains a fresh database delivery authorization before each Expo request. Existing device registration generation/revision checks and logout/session invalidation remain in place; these changes do not alter token registration or notification content.

Development and production use the same EAS project and application identifiers. The code does not prove that an Expo token belongs to only one environment. If a device token is present in both databases, enabling production delivery could reach that device from either environment's authorized workflow. Keep production delivery disabled, do not copy tokens between environments, and avoid using production credentials or user data in controlled tests. Strict token ownership proof is deferred by decision.

Delivery receipts, automatic invalid-token management, additional rate limits, expanded monitoring, App Attest, and Play Integrity remain deferred. The current emergency stop prevents new dispatch after the server observes the stop; it cannot retract already accepted requests or replace operational monitoring.
