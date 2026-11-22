Card credit acceptance

Scope: unified-ledger card refund/credit arithmetic and tests/card-credit-acceptance.test.ts only. Amounts below are integer minor units.

Implemented rules

- A refund changes the card liability by the full refund amount. Credit-asset delta is max(0, -newLiability) - max(0, -oldLiability); refunding positive debt does not create a card-credit asset.
- A refund restores only reserve actually released plus any increase in positive card credit. It does not restore the unreserved portion of unfunded debt as category funds.
- A purchase consumes existing positive credit first. Category-funded consumption excludes the portion covered by credit; reserve is capped by both category-funded consumption and resulting payable debt.
- A category-card purchase that makes ready-to-assign negative is rejected with an explicit unfunded-credit-shortfall error.

Acceptance cases

1. Unfunded debt refunded in full: cash and ready-to-assign remain 10,000; credit remains zero; liability becomes zero.
2. Paid 1,000 purchase refunded in full, then 600 purchase: 1,000 payment reduced bank cash; remaining credit is 400; no new reserve is created.
3. Paid 1,000 purchase refunded by 400, followed by 600 purchase with 200 newly allocated: 400 credit covers part of the purchase; the remaining 200 is reserved; payable liability is 200.
4. Canonical 3,000 purchase/payment and 1,000 refund checkpoints: after refund, card credit is 1,000 and food envelope is 1,000; after 600 purchase, credit and envelope are each 400; after allocating 200 and making the next 600 purchase, liability and reserve are each 200, food envelope is zero, and expense total is 3,200.

Verification performed with Nix-provided Node.js 22.23.4 and poppler-utils 26.10.0

- Focused card-credit and unified-ledger tests: PASS, 26 tests.
- Full suite: FAIL, 211 passed / 6 failed across 5 files. Reported failures include stale expected liability 1,000 versus the sequentially computed 2,000 in financial-acceptance.test.ts and financial-acceptance-api.test.ts; reporting/reconciliation and UI failures in reconciliation-api.test.ts and tests/ui/app.test.ts; and a backup-restore HTTP fixture failure. Those files are outside this change's permitted edit scope.
- npm run check: PASS, svelte-check reports 0 errors and 0 warnings; API TypeScript check passed.
- npm run build: PASS, Vite/PWA verification and API TypeScript build passed.
- The real SQLite HTTP acceptance fixture was exercised via financial-acceptance-api.test.ts and reaches its later prepayment-refund assertion, then fails on its expected liability of 1,000 (actual 2,000). No server/UI/reporting/reconciliation tests or files were changed.
