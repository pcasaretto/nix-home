# Bank statement reconciliation API

Authenticated endpoints: POST `/api/accounts/{accountId}/reconciliation/preview`, POST `/api/accounts/{accountId}/reconciliation/approve`, GET `/api/accounts/reconciliations`.

Amounts are signed integer minor units and bank assets use positive normal balances (not the card-liability convention). Preview body supplies `accountType`, `accountName`, ISO `cutoff`, `statedClosingBalance`, `reviewedIds`, and `completeHistory: true`. IDs are unified ledger event IDs; selection MUST include the latest actual opening/prior-opening anchor for the account. Completeness attestation alone never manufactures an opening balance. Account identity/name are resolved using metadata effective on or before the cutoff; future-created accounts and future renames are not applied. A transfer appears once and is signed by its bank-side direction. Only opening, income, cash spend, transfer and source-bank card-payment movements are eligible. Allocation/reserve events do not move bank cash. Cash-spend purchase-correct/void history affecting the selected account is rejected because reconciliation does not yet normalize those historical movements; unrelated-account corrections remain governed by the shared engine. Explicit reviewed selection is manual evidence, not cleared or bank-verified. Pending/unselected entries remain in working balance.

Preview includes account identity/type, anchor, selected/excluded IDs, working and calculated statement balances, discrepancy and global source revision. Approve adds only immutable evidence, requires exact preview/revision, complete history and zero discrepancy, and uses `operationId` for exact retry (changed payload conflicts). Evidence remains snapshot-bound; later economic history validity is not yet recomputed. Account creation and legacy registration must already exist through `/api/accounts`.

Example preview request:

```json
{
  "accountType": "checking",
  "accountName": "Everyday",
  "cutoff": "2026-05-31",
  "statedClosingBalance": 97000,
  "reviewedIds": ["open-checking", "income-may", "cash-spend-1", "transfer-1", "card-payment-1"],
  "completeHistory": true
}
```

The preview reply includes `openingBalance`, `anchorEventId`, `reviewedIds`, `excludedIds`, `workingBalance`, `calculatedStatementBalance`, `statedClosingBalance`, `discrepancy`, `sourceRevision`, and `manualSelection: true`. Approve sends the same request fields plus `operationId`, `sourceRevision` from the preview, and the exact `preview` object. `GET /api/accounts/reconciliations` returns records with `status: "snapshot-bound"`, receipt, and the persisted request/preview/revision evidence. Snapshot-bound is not a claim that later ledger changes have been revalidated.
