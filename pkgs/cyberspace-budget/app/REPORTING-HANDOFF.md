# Reporting foundation handoff

## Implemented

- `GET /api/unified/report` is bearer-authenticated and read-only. It reads the unified event stream and reports the repository-wide revision.
- The typed contract accepts inclusive `startDate`/`endDate` (valid ISO dates, at most 366 days), optional category and account filters, and grouping by category or month. Unsupported keys, including payee, are rejected.
- Expense rows are actual cash spends and card purchases. Unified projection validation and active void/categorization behavior are reused; transfers, card payments, allocations, and openings are not expenses. Income is reported separately.
- Responses include filters, integer minor-unit totals with safe-integer checks, grouped totals and source transaction IDs, transaction rows for drilldown, and a missing/incomplete-history caveat. Results above 500 transactions are rejected.
- Reports UI exposes date/category/account filters, category/month grouping and drilldowns. It says analysis is deterministic and no natural-language adapter is configured.

## Verification

- Baseline before edits: 85 tests passed (8 files).
- Final `npm test -- --reporter=dot`: 88 tests passed (9 files).
- Final `npm run check`: passed, zero Svelte errors/warnings and API TypeScript check passed.
- Final `npm run build`: passed, Vite production build and API TypeScript build.
- API test verifies unauthorized read rejection, invalid query rejection, valid read response and unchanged unified event cursor.

## Limits

There is no payee field in the unified event contract, so payee filtering/grouping is not offered. This is a typed deterministic query endpoint, not conversational AI. Report totals use effective purchase date. The history caveat does not establish completeness of the source ledger. No ledger semantics were intentionally changed.
