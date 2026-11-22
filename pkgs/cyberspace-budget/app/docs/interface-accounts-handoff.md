# Accounts interface implementation handoff

## Scope

Implemented the Accounts-focused experience in `src/AccountsHub.svelte`, expanded `tests/ui/accounts-hub.test.ts`, and added the isolated synthetic browser QA runner `scripts/browser-accounts-design.mjs`. No edits were made to `App.svelte`, `style.css`, existing shared browser harnesses, server/ledger code, Nix configuration, dependencies, or `src/accounts-client.ts`.

The existing component props remain `token`, `localMode`, `networkAccess`, `onCategorySetup`, `onAddTransaction`, and `onImport`; the three callback props retain no-op defaults and the other existing props remain compatible.

## Behavior delivered

- Overview focuses on active account rows and one Add account action. Closed accounts remain behind an explicit reveal toggle; loading does not show a false empty state.
- Creation is a separate focused form with Cancel, inline field errors, decimal minor-unit parsing without guessing separators, explicit zero opening support, and an upfront zero-only credit-card opening constraint.
- Create requests freeze IDs, revision, and payload for uncertain retries. A known revision conflict blocks another create until account data is refreshed; after refresh the form remains available for review and a new explicit submit.
- Success is not announced or navigated to until account refresh confirms the created account.
- Account detail uses Add transaction as the primary action and places secondary actions under More. Transfer and reconciliation are focused workflows.
- Reconciliation preview confirmation is cleared when preview inputs change. An uncertain approval freezes the entire request body and operation ID, disables input changes, and exposes only an identical retry. Success is announced only after account refresh.
- Mobile form spacing keeps the create action above the fixed navigation on the 390px viewport. Styles are scoped to the component.

## Verification (latest runs)

- Targeted UI suite: `13 passed` (`tests/ui/accounts-hub.test.ts`).
- `npm run check`: passed, 0 Svelte errors and 0 warnings; API TypeScript check passed.
- `npm run build`: passed; PWA build verification and API build passed.
- `scripts/browser-accounts-design.mjs`: passed with Nix Chromium, local Caddy, and a temporary synthetic SQLite database. Verified zero and nonzero creation, reload persistence, decimal validation, uncertain create retry with no duplicate, console/page errors, and horizontal overflow checks.
- Actual overview, create, validation, and detail screenshots were inspected at desktop 1440px and phone 390px. Populated overview rows, inline balance feedback, and detail action hierarchy were legible; no horizontal overflow or visible fixed-navigation overlap remained in the tested views.
- Synthetic-only screenshots are under `artifacts/accounts-design-qa-synthetic/`:
  - `accounts-overview-desktop.png`, `accounts-overview-phone.png`
  - `account-create-desktop.png`, `account-create-phone.png`
  - `account-validation-desktop.png`, `account-validation-phone.png`
  - `account-detail-desktop.png`, `account-detail-phone.png`
  - `accounts-populated-desktop.png`, `accounts-populated-phone.png`

## Full-suite caveat

The latest full `npm test` run reported 283 passing and 5 failing tests, all in the concurrently changing `tests/ui/app.test.ts`. The failures expect the previous unified-ledger Activity screen and its CSV/reconciliation controls; the rendered app instead showed the Activity screen from the concurrent `Activity.svelte` work. No files in that area were changed as part of this Accounts scope. Earlier, before that concurrent UI state changed, the full suite passed 288 tests. Re-run the full suite after the parent integrates the concurrent work.

## Not performed

No live credentials or financial data were used. No deployment, Nix activation, backend change, or live financial write was performed. The parent owns integration and deployment authorization.
