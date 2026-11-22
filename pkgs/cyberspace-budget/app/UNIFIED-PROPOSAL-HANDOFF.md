# Unified constrained-budget proposal milestone

## Delivered

Added `src/unified-budget-proposal.ts` as an independent, typed, deterministic preview function and `tests/unified-budget-proposal.test.ts`. The existing legacy proposal engine/UI, unified API, and event stream remain unchanged and isolated. No provider/model integration is present or implied; this is deterministic budgeting logic, not a conversational adapter.

## Exact preview semantics

- Caller supplies the unified event snapshot, its global source revision, target month, three reference months, explicit category-ID exclusions, and `confirmCompleteHistory: true`. The function requires exactly three distinct, consecutive, completed months before the target. Sorting allows references to be supplied in any order; the returned `referenceMonths` are ordered.
- History completeness is an explicit caller confirmation, not something the ledger can infer. A zero-spending month in confirmed history contributes zero.
- Supported policy is only `top-up-available-to-average`. Any other policy is rejected. Per category, the target is `max(current available envelope balance, floor((three-month total + 1) / 3))` minor units. This is half-up rounding for thirds with integer arithmetic. The delta is nonnegative, and no existing envelope balance is removed. Excluded categories retain their current available balance and have zero delta. Exclusions are literal category IDs; there are no inferred groups.
- Spending samples count dated `cash-spend` and categorized `card-purchase` events only. Card payments, cash transfers, cash openings, income, and allocations are not spending. Void events effective by the end of each reference month exclude the voided purchase/spend from that sample. The unified ledger projection is used for current envelope availability and `readyToAssign`, so card reserves are not counted twice as free cash.
- Preview reports per-category reference spending, average, available-before, target-available and integer delta, plus actual unified `readyToAssign`, aggregate top-up requirement, shortfall, and eligibility. The current projection is evaluated through the target month. The global repository revision is supplied as snapshot identity, but the pure function cannot itself fetch or prove that the supplied events correspond to that revision.

## API integration and limits

Authenticated `POST /api/unified/proposal/preview` and `/api/unified/proposal/apply` now accept the typed proposal fields, with `expectedRevision`; apply additionally requires `operationId` and the exact preview response. The server sources the unified stream and global revision itself, rejects stale revision or altered preview, recomputes proposal policy and actual ready-to-assign funds, and appends only positive allocation deltas in one repository batch. Immutable request/preview/revision evidence is stored with the durable operation receipt. An exact retry returns that receipt across restart; changed request evidence conflicts. Existing bearer authentication, origin protection, JSON content-type and body-size limits apply.

Preview remains non-mutating. Apply rejects insufficient funding and zero-top-up proposals. The UI is unchanged and has no proposal preview or Apply control. This is deterministic typed budgeting logic, not a natural-language agent/provider integration.

Other domain limits remain: completeness is user-confirmed rather than backed by source/account reconciliation evidence; unified projection rejects unsupported card correction/refund cases; proposal category history uses current event categorization when producing historical samples; and explicit HTTP insufficient-funds/no-write behavior remains a coverage gap.

## Source-plan context

The app contains `BUDGET-PROPOSAL-HANDOFF.md`, `UNIFIED-LEDGER-HANDOFF.md`, and `UNIFIED-API-HANDOFF.md`; no separate source-plan file was present in the app tree. The prior handoff explicitly described the old proposal as read-only and Apply-disabled pending validated funding and atomic commit support. This API integration adds that typed server-side boundary without UI work.

## Verification (API integration update)

- New focused tests: 4 passed after test-first implementation.
- Real temporary SQLite HTTP integration: proposal preview, positive top-up apply, excluded category unchanged, stale preview rejection, missing auth and cross-origin rejection, durable exact retry after server restart, changed-request operation-ID conflict, and final balance projection.
- Full suite: `npm test` — 8 files, 75 tests passed.
- `npm run check` — Svelte diagnostics 0 errors/0 warnings; API TypeScript check passed.
- `npm run build` — Vite production build and API TypeScript build passed.
- Residual limit: explicit insufficient-funds/no-write HTTP case and concurrent-writer race are not separately covered by the new integration test; repository expected-revision transaction remains the final race guard. Completeness is user-confirmed; unsupported correction/refund semantics remain as documented above.
- No host/config/Nix files, credentials, provider calls, deployments, commits, or external systems were touched.
