# Regression coverage handoff

## Investigation and discrepancy

The requested historical baseline is 50 tests in six files; the current supplied baseline is 30 tests in four files. The original task material available under `.hermes/plans` includes `budget-luna-sqlite-task.md`, the source plan `2026-11-08_182312-cyberspace-budget.md`, and foundation/autonomous task/review handoffs. Those plans specify behaviors and intended test areas, but do not identify or contain the missing test files/cases. `git log --all` and `git ls-tree` contain no tracked history for `pkgs/cyberspace-budget/app` because the package is untracked in this checkout. Existing `dist/tests` contains compiled copies of the current three non-UI test files, not an earlier suite. No other matching budget test handoff or recoverable original tests were found. Therefore the 20-test / two-file difference cannot be attributed to specific removed cases or files, and the original 50 tests are not claimed as restored.

One earlier handoff (`FRONTEND-HANDOFF.md`) reports “three prior suite files and the new component-to-API UI tests,” while its test command reports only 30 tests. The checked-in current layout has four test files: domain, API, SQLite repository, and UI. The independent 50/six historical count is not reconstructable from these artifacts.

## Work completed

Kept the existing frontend suite unchanged. Added four isolated API regressions in `tests/api.test.ts`: unauthorized event/projection reads; malformed JSON and malformed append shape with no writes; semantically invalid batch rollback plus same-operation-ID valid retry; and cross-origin mutation rejection with no writes. The existing API integration case also exercises oversized-body rejection, authenticated append/read/projection, identical retry, changed-payload conflict, stale revision, invalid batch, and restart persistence.

Existing domain tests cover immutable categorize/void events and replay, reserve/funding behavior, independent missing-category and funding-gap issues across months, single-use assignments, month cutoff, cash shortfall vs funding gap, and overpayment credit. Existing repository tests cover durable append/read/reopen/retry, conflicting retry payload, stale revisions, batch rollback, UPDATE/DELETE trigger rejection on both application tables, and two-connection expected-revision serialization. The two-connection check is sequential after the first commit, not a simultaneous barrier-controlled race.

No production/domain behavior was changed. UI token handling remains component-memory-only.

## Verification

From `pkgs/cyberspace-budget/app`:

- `npm test -- tests/api.test.ts --reporter=verbose`: 5 passed, 1 file.
- `npm test -- --reporter=verbose`: 34 passed, 4 files (the final executed suite).
- `npm run check`: passed; Svelte reported 0 errors and 0 warnings; API TypeScript check passed.
- `npm run build`: passed; frontend and API builds completed.
- `npm audit --audit-level=low`: reports 3 low-severity findings through `deepmerge` in the Svelte Vite plugin dependency tree; npm says no fix is available. Exit status 1 at the requested low threshold.

The requested historical 50/6 count remains unexplained and unrecoverable from available Git/history/generated artifacts. Present executable coverage is 34 tests in four files; no assertion was removed or weakened to obtain a pass.