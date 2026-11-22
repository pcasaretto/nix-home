# Cyberspace Budget implementation handoff

## Latest continuation status (2026-11-08)

This continuation did not complete the assigned acceptance target. Node 22.23.4 provides `node:sqlite` (`DatabaseSync`) in this environment, but no durable SQLite repository was implemented. Two regression cases were added first and observed failing; the domain replay was changed, but final tests still fail (8 total, 2 failing): voided purchases leave empty account totals undefined, and categorization applied in a later month erases the prior-month unresolved marker. No SQLite real-file, restart, trigger, rollback, idempotency, or concurrent-writer tests were run. Typecheck and audit were not reached after the final failing test command. Do not treat this package as meeting the requested durability/correction acceptance criteria.

## Delivered scope

This is a tested TypeScript financial-domain foundation only—not an integrated budgeting application. Files in this package include `src/domain.ts`, `tests/domain.test.ts`, `docs/domain-contract.md`, `package.json`, `package-lock.json`, `tsconfig.json`, this handoff, and the earlier `FOUNDATION-HANDOFF.md`. No files outside `pkgs/cyberspace-budget/` were intentionally edited. No commit, deployment, real financial data, activation, or external account access was used.

`src/domain.ts` defines validated immutable event variants for category assignments, credit-card purchases/payments, categorization, and voids. The in-memory `EventStore` encapsulates its event array, returns frozen copies, checks duplicate event IDs, operation-id payload conflicts, and expected stream revision. Projection replays in effective-date order (append order breaks same-date ties), has an optional as-of month, consumes assignment funds once per purchase, and reports purchase expense, card liability, bank cash movement from payments, reserve, funding gap, and uncategorized IDs separately. Date, payload shape, nonnegative safe-integer amounts, and cumulative overflow are checked.

## Verification actually run

Using ephemeral `nix shell nixpkgs#nodejs_22` (Node v22.23.4, npm 10.9.9):

- `npm install --save-dev vitest@5.1.0`: completed; audit reported zero vulnerabilities.
- `npm test`: 6 tests passed in 1 file.
- `npm run check`: initially failed because a test fixture helper was not typed for the event union; corrected with an explicit fixture cast. Rerun required for final status.
- `npm audit`: zero vulnerabilities after Vitest 5.1.0 update.

The prior observed test failures drove fixes for repeated assignment reuse and payment ordering; retained assertions cover payment-not-expense, uncategorized/funding gap, categorization, revision/idempotency, one-use funding and future assignments not funding prior purchases. No checks for application build, API, SQLite, browser, PWA, sync, authentication, or provider integration exist, so none are claimed.

## Important limitations / unresolved defects

The store is in-memory, not persistent SQLite; append-only guarantees do not yet extend to any database, browser outbox, attachments, sessions, agent state or sync receipts. `void` currently removes a purchase from the active purchase map but does not reverse all already accumulated projection totals/reserves; do not rely on void projection until a regression and corrected replay implementation land. Categorization changes active classification but does not reallocate payment reserve, so it does not implement full corrected historical projection. Correction events must be modeled as replay-time state changes before release.

The product UI, budget/register/reports, account opening balances, full bank balances, cash envelopes, month carryover, splits, transfers, refunds, reconciliation, CSV/import/export, authentication/CSRF, API, SQLite schema/migrations, offline queue, PWA assets, agent tools/jobs/proposals, and optional vision/provider adapter remain unimplemented. Missing categorization and funding are exposed independently for active card purchases, but full carry-forward month projections are not implemented. Credit card liability/payment accounting remains a narrow prototype, not a complete card/payment ledger; it clamps liability at zero and does not yet model payment overspend with correct cash-budget effects. No persistent operation receipt means idempotency is only in-memory. There is no deployment package/configuration or system activation.

## Commands / startup

From `pkgs/cyberspace-budget/app` with Node 22 and npm:

- `npm ci`
- `npm test`
- `npm run check`

There is no app server or runnable UI startup command yet. Never use real financial data with this prototype. No OCR is present; no model/provider is configured or claimed.
