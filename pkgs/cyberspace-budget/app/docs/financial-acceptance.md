# Financial acceptance reference

All amounts are synthetic integer minor units (cents), not real account data. The expected figures were computed from the listed movements before running the projector. The integration test submits the same two-month sequence to the authenticated HTTP API backed by a temporary SQLite file, then reads the HTTP projections/reports and directly inspects SQLite.

## Golden checkpoints

Opening cash: checking 200,000 + savings 50,000 = 250,000. January income is 100,000. January allocations are food 30,000 and home 20,000. Cash food spending is 5,000; a funded Visa home purchase is 8,000; a later Visa purchase is uncategorized and unfunded at 12,000.

January 31:
- Bank cash: 250,000 + 100,000 - 5,000 = 345,000.
- Envelopes: food 25,000; home 12,000 after the 8,000 funded-card reserve.
- Card reserve 8,000; Visa liability 20,000; ready-to-assign 300,000.
- Expense 25,000; uncategorized source `jan-uncategorized-unfunded` persists.
- Conservation: 300,000 RTA + 25,000 food + 12,000 home + 8,000 reserve = 345,000 total bank cash. A total-equality assertion alone can still pass with negative RTA; acceptance also requires nonnegative actual available cash after both envelopes and card reserves.

February resolves the two independent issues in order: reserve 12,000 for the January uncategorized purchase; then categorize that same source to food. The category action must not reserve it again. Correct the still-unpaid 8,000 purchase to 6,000 before payments. Make a 5,000 partial then 13,000 final payment; void the January 5,000 cash purchase. February income is 50,000 and allocations are food 15,000 and home 10,000.

February 28:
- Bank cash: January 345,000 + February income 50,000 + 5,000 returned by the historical cash void - 5,000 - 13,000 card payments = 382,000.
- Envelopes: food 45,000 (25,000 + 15,000 + 5,000 restored by void); home 24,000 (20,000 - 6,000 card funding + 10,000).
- Card reserve and Visa liability are zero; RTA is 313,000; expense is 18,000 (12,000 uncategorized purchase + corrected 6,000 funded purchase; voided cash purchase excluded).
- No uncategorized purchase remains; all original source IDs plus correction/void events remain in the event stream.
- Conservation: 313,000 RTA + 45,000 food + 24,000 home + 0 reserve = 382,000. Card payments are not expenses.

A separate March API fixture follows the February paid-refund credit: February's 1,000 paid refund leaves Visa at -1,000 liability (a 1,000 credit). A March 4,000 purchase consumes that credit, leaving 3,000 debt and reserve; its linked 1,000 pre-payment refund then leaves 2,000 liability and reserve. March expense is 3,000 (the February refund reduced expense by 1,000; March purchase 4,000 less March refund 1,000), while food envelope rises by 1,000 from the refund. Refunds are linked to an existing card purchase, must occur after that purchase, and aggregate refunds cannot exceed its corrected net purchase amount.

## Executed acceptance matrix

| Gate | Result | Evidence |
|---|---|---|
| Two-month month-specific projections preserve Jan history and show independent classification/funding issues | PASS | `tests/financial-acceptance.test.ts`; `tests/financial-acceptance-api.test.ts` |
| Funding then categorization does not double-reserve; partial/full card payments affect cash/reserve/liability, not expense | PASS | Engine and real HTTP/SQLite tests |
| Unpaid correction, void, and linked pre-payment refund preserve source records and recompute reports | PASS | Engine/report and HTTP/SQLite tests |
| Bank cash conservation at both monthly checkpoints | PASS | Explicit engine and API equations |
| Every allocation/reserve operation preserves nonnegative RTA after existing card reserves; negative envelope deltas release only existing envelope funds | PASS | `tests/financial-reserve-safety.test.ts`; reserve-only movements do not debit bank cash |
| Invalid HTTP allocation is rejected without event, receipt, or revision changes | PASS | Temporary SQLite HTTP test; sequential append validation |
| Same request retry before and after API restart does not duplicate events, receipts, or money | PASS | SQLite counts/revisions and identical receipts |
| Every application table rejects direct UPDATE and DELETE | PASS | API test enumerates persistent SQLite tables and tests both operations |
| Linked refund after payment creates a positive card-credit asset without changing bank cash or income | PASS (bounded) | `tests/financial-acceptance.test.ts`; `tests/financial-acceptance-api.test.ts` verifies HTTP append, projection and close/reopen idempotent retry for a paid refund. |
| Full positive-credit workflow: category restoration, spending credit before debt, shortfall handling, reconciliation sign conversion, refund-date reporting, and UI visibility | BLOCKED | Not all acceptance paths have real API coverage; reporting still attributes refund reduction to the original purchase date, reconciliation only accepts owed-positive statement input, and the UI does not expose signed credit assets. |

## Remaining release blocker

Paid refunds now append and replay with signed liability and separate card-credit asset fields. This is not a completed positive-credit release gate: broad spending, reconciliation, reports, display and regression cases remain incomplete. This document records only the bounded executed result above; it does not claim pilot readiness.

The existing one-action-per-purchase correction policy remains unchanged. A source purchase cannot be corrected more than once; paid purchase correction remains unsupported unless the correction is effective before the payment. Corrections after payment need linked refund/credit accounting.
