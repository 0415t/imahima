# iOS Build 8 identity storage diagnosis

## Goal

Distinguish expected missing identity files from parent-directory, access, I/O, record, Keychain, and key-inspection failures without weakening device ownership checks or mutating state during diagnostics.

## Evidence-led scope

- Preserve authentication, logout, push registration, installation ownership, key generation, and signing behavior.
- Make native read failures use fixed categories; never include NSError text or paths.
- Validate the existing identity directory read-only before checking its files.
- Surface the native identity result alongside the independent diagnostic checks.
- Keep absent marker and record as an uninitialized state; never convert access/I/O failures into absence.

## TDD implementation steps

1. Add regression tests for file-not-found, parent-directory, access-denied, generic I/O, record corruption, Keychain access, and missing key attributes; verify the source-level read-only and ordering invariants.
2. Run targeted tests and confirm they fail for the current implementation.
3. Implement the smallest fixed-code Swift classification and read-only directory check; mirror accepted codes in the TypeScript allowlist.
4. Add the native status/code row to startup and sign-in diagnostics; preserve existing gate decisions.
5. Run targeted tests, the project test suite, typecheck, lint, and diff checks; review Swift manually and run the security diff scan.

## Limits

Windows has no Xcode/iOS Foundation runtime here. Source-level checks cannot establish the exact iOS NSError produced on Build 7 or prove the Swift target compiles. Device validation remains required before treating the runtime cause as confirmed.
