# Budget slice handoff

Scope delivered: integrated `BudgetCategories.svelte` into the ordinary App Budget route, with focused Assign money and Manage categories routes. This is the bounded Budget slice only; Activity and Reports were not redesigned.

## Behavior

- The initial Budget view is the Ready to assign summary and category list. Categories are named from metadata, grouped using actual group metadata, and include zero-available categories. Unresolved balances display as “Needs category”; no internal IDs are shown in the ordinary list.
- The list has one secondary Manage categories action. CategoryManagement is rendered on its own view, with a Back to Budget action.
- Assign money opens a focused form with a named category dropdown and decimal amount. It rejects missing categories, zero, excess precision, and unsafe integer amounts before posting. A valid amount is converted textually to integer minor units and appended as one allocation event at the current unified ledger cursor. Cancel returns to Budget without a write. Refresh failure does not report success.
- A no-account budget shows “Add your first account” and a single Add account action, routed through the existing AccountsHub. AccountsHub and its client were not edited.
- Existing proposal, assistant, category-setup and diagnostic compatibility UI remains reachable only from Settings > Open advanced budget tools. No month selector was added to the all-time projection.

## Verification

- RED/GREEN UI acceptance: `tests/ui/budget.test.ts` — 5 passed.
- Focused UI regression set: `npm test -- --run tests/ui/budget.test.ts tests/ui/app.test.ts tests/ui/first-run.test.ts tests/ui/category-management.test.ts` — 4 files, 48 tests passed. Financial assertions for proposal payloads, integer conversions, stale conflicts, retries, and exact balances were retained; old proposal paths now enter through Settings > Advanced.
- `npm run check` — final Nix check passed with zero errors; it emits one unrelated warning in Worker B’s `AccountsHub.svelte` (`onCategorySetup` unused export). That file was left untouched.
- `npm run build` — frontend, PWA verification, and API build passed.
- Local unwrapped `npm test` used Node 26 without Poppler and failed only the two PDF extraction tests because `pdftotext` was unavailable. The authoritative Nix package build supplies its declared Node 22 and Poppler dependencies and passed end-to-end: `nix build .#cyberspace-budget --no-link --print-build-logs`; all 50 test files / 286 tests passed, including PDF tests and AccountsHub tests. Build, PWA verification, check, tests, and package installation all completed.
- Real rendered browser screenshot used Nix Chromium and synthetic API fixtures only; no live account or financial writes were performed. Screenshot: `docs/screenshots/budget-synthetic-1440.png`.

## Handoff boundary

This does not claim completion of broader interface integration or deployment. Parent owns broader integration and visual/security journey review. No backend, host configuration, deployment, shared browser harness, or Account worker files were changed. The first Nix build attempt exposed that the new component was absent from the Git-backed flake source snapshot; the component and its acceptance test were marked intent-to-add narrowly, and the subsequent complete Nix build passed.
