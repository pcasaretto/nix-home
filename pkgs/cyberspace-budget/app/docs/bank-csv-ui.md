# Bank CSV review UI integration contract

This is a reusable, standalone review component only. It is intentionally not mounted in `Accounts.svelte` or `App.svelte`; Accounts integration is a separate follow-up after its active owner finishes. It does not reconcile accounts or call provider/model services.

## Component

Import `BankCsvImport` from `src/BankCsvImport.svelte` and provide:

```ts
type BankAccount = {
  id: string;
  name: string;
  type: 'checking' | 'savings';
  closed?: false;
};
type BankCategory = {
  id: string;
  name: string;
  archived: boolean;
  resolved: boolean;
};

<BankCsvImport
  token={string}
  account={BankAccount}       // selected open, registered bank account
  currentRevision={number}    // current GLOBAL event revision
  localMode={boolean}
  categories={BankCategory[]} // optional default []; exact metadata IDs only
  onApplied={(result: unknown) => void | Promise<void>}
/>
```

The parent owns account selection and supplies a registry-backed account; the component displays its name and never accepts a free-form account string. Pass current global revision and known category IDs from the parent's current loaded state. `onApplied` should refresh the account registry and global financial data (and update the revision prop). The component invokes it only after an HTTP-success apply response. In local mode file selection, preview, and apply are disabled.

## HTTP/API contract

`src/bank-csv-client.ts` exposes `previewBankCsv(token, accountId, request)` and `applyBankCsv(token, accountId, request)`. Both use same-origin authenticated JSON POST requests to the routes described in `docs/bank-csv-import.md`:

- `/api/accounts/{encodeURIComponent(accountId)}/import/csv/preview`
- `/api/accounts/{encodeURIComponent(accountId)}/import/csv/apply`

Mapping is the server parser's strict contract: `date`, `description`, optional `reference`, and either signed `amount` plus `positiveMeans: 'inflow'`, or distinct `debit`/`credit`. `dateFormat` is `YYYY-MM-DD`, decimal mark is `.`, delimiter is comma or semicolon, and empty/zero policies are `review`. CSV is UTF-8 and limited to 1,000,000 bytes; server parser bounds to 2,000 data records. Amounts in review are signed integer minor units. The client does not send event amounts to apply.

Preview response uses the actual server fields: `accountId`, `accountType`, `sourceHash`, `sourceRevision`, `globalRevision`, `reconciliationStatus: 'not-reconciled'`, and `rows` with `sourceRow`, `raw`, `sourceReference`, `date`, `description`, `amountMinor`, `direction`, `issues`, `candidate`, `matchCandidates`, `knownExternalReference`, and `question`. Issues and absent candidates block Apply. The UI exposes explicit income confirmation, known-category cash-spend, explicit match candidate ID, or ignore decisions; it does not infer income. If preview returns possible existing ledger/transfer/card-payment candidates, the UI restricts the row to matching one of those IDs or ignoring it, not posting a second expense. If no candidate fits, record the transfer/payment separately first, then re-preview.

Apply repeats the exact preview request fields (`csv`, `mapping`, `expectedRevision`) and includes the full server preview, one decision for every returned source row, and an operation ID. The operation ID and serialized full request are frozen before the network call. A network/uncertain response locks source and mapping and offers only retry of the identical bytes/operation ID. A 409 clears preview/decisions and requires a fresh preview. A duplicate-source rejection is surfaced as an error, never as success. On HTTP success, parent refresh belongs in `onApplied`.

## Parent wiring checklist

1. Mount only when an open registered checking/savings account is selected; keep category metadata sourced from the existing category registry/projection.
2. Supply the current global revision, not an account-local cursor.
3. Implement `onApplied` to reload accounts and the unified/global data before allowing another review.
4. Keep this component independent from reconciliation approval; successful import is explicitly labelled not reconciled.
5. Add browser-level Accounts integration/acceptance tests when the Accounts owner is ready. Existing standalone coverage is `tests/ui/bank-csv-import.test.ts`; API schema examples and validation are exercised in `tests/bank-csv-api.test.ts`.
