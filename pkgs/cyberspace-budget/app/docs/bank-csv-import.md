# Bank CSV preview/apply API

Status: server API slice in progress; this does not include the Accounts/reconciliation UI or complete linked-match workflows. Import never reconciles an account.

## Routes and security

Authenticated JSON POST routes:

- `/api/accounts/{accountId}/import/csv/preview`
- `/api/accounts/{accountId}/import/csv/apply`

`accountId` is URI-decoded and must identify an open registered checking or savings account. Bearer authentication, same-origin mutation checks, JSON content-type validation, a 1 MB CSV parser bound, and the server request-body bound apply. The global event revision is used for snapshot binding.

## Preview request

```json
{
  "csv": "Date,Memo,Ref,Amount\n2026-01-03,Payroll,pay-1,25.00\n",
  "mapping": {
    "date": "Date",
    "description": "Memo",
    "reference": "Ref",
    "amount": "Amount",
    "positiveMeans": "inflow",
    "dateFormat": "YYYY-MM-DD",
    "decimalMark": ".",
    "delimiter": ",",
    "zeroAmount": "review",
    "missingAmount": "review"
  },
  "expectedRevision": 4
}
```

Mapping must select one signed inflow-positive amount field or distinct debit/credit fields. Dates are strict `YYYY-MM-DD`; decimal mark is `.` and amounts are integer minor units with at most two decimals. Parser bounds are 1,000,000 UTF-8 bytes and 2,000 data records. Raw row fields, physical record ordinal, reference, signed amount, direction, and parser issues are returned as evidence. `sourceHash` is SHA-256 of the exact UTF-8 CSV string.

Response contains `accountId`, `accountType`, `sourceHash`, `sourceRevision`/`globalRevision`, `reconciliationStatus: "not-reconciled"`, and `rows`. Each valid row has a positive-magnitude candidate movement, but candidate type alone is not authorization: inflows require an explicit user decision to classify genuine external income; withdrawals require a known category with sufficient envelope funds. Rows remain unresolved when parsing fails. Questions distinguish income confirmation, category selection, and the need to resolve transfer/match rows first.

Rows expose `matchCandidates` only for exact account/date/signed-amount ledger movements (including transfer sides and source-bank card payments); similarity never auto-matches. If a source reference appeared in a prior import, `knownExternalReference` is surfaced. A same-reference row whose date/amount changes carries a blocking issue. An exact prior reference must be explicitly matched to an eligible ledger event or ignored; it cannot be posted again. Cross-import reference mapping is stored in immutable import-receipt evidence.

## Apply request and row decisions

Apply repeats `csv`, `mapping`, and `expectedRevision`, and adds the exact server `preview`, `operationId`, and one `decisions` item per returned `sourceRow`:

```json
{"sourceRow":2,"action":"income"}
```

```json
{"sourceRow":3,"action":"cash-spend","category":"food"}
```

```json
{"sourceRow":4,"action":"ignore"}
```

```json
{"sourceRow":5,"action":"match-existing","candidateId":"ledger-event-id"}
```

The current API accepts explicit `income`, `cash-spend`, `match-existing`, and `ignore` actions. Every row must have exactly one known, unique ordinal decision. Unknown/archived categories, direction/action mismatch, unresolved source rows, invalid match candidates, stale revision or changed preview reject the entire operation. No arbitrary category is chosen. Matching is evidence-only and does not append money. No client-supplied event amount is used.

The server reparses the submitted source, recomputes the preview, verifies category/account state, constructs movements from parsed signed values, and runs the unified ledger projection before append. The event batch and immutable receipt/evidence are appended through the SQLite repository under the expected global revision. Receipt evidence preserves the complete original CSV, mapping, decisions, preview/raw rows, SHA-256, and row ordinals. Exact operation-ID retries return the original receipt before rejecting an advanced revision; changed operation payloads conflict. Reapplying the same source/account/mapping under a new operation ID conflicts using persistent receipt evidence. Separate same-date/same-amount rows are not collapsed; deterministic event identity includes source hash and row ordinal.

## Known remaining gates

This API slice is not the whole bank CSV milestone: Accounts UI and browser review/reconciliation remain separately owned and unverified. Ledger matching validates account/date/signed amount and requires explicit candidate selection; source references are preserved and cross-file repeats/conflicts are checked against prior import receipts.
