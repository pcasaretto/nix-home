# Account UX redesign and creation investigation

## Acceptance disposition

This is a product-acceptance repair, not a cosmetic pass. The account overview is now a list of named balances with one primary “Add account” action. Create, account detail, transfer, and reconciliation are separate focused screens. Transfer and reconciliation are available only after opening a specific account. Rename/close controls sit under that account’s settings. Legacy-ID registration and technical receipt JSON are not exposed in the normal account UI.

## Creation failure: reproduced or not

No reliable root cause for Paulo’s reported creation failure was established. The report did not include the failing device/browser, account type, entered values, visible validation/error message, or whether the account appeared after reload. I did not assume cache state, locale formatting, or a particular amount/date caused it.

Evidence collected:

- Compared the frozen deployment source with the worktree: original `src/Accounts.svelte` and `src/accounts-client.ts` were byte-identical. `src/App.svelte` has the current worktree edits; this is not evidence that the live user reproduced the same path.
- The existing private-access browser harness created a synthetic checking account through local API + real Caddy and verified the named balance after reload; it made no live financial writes.
- After the redesign, the same style of isolated browser run exercised the new frontend against a temporary SQLite API behind local Caddy. Synthetic account creation returned to a named account detail with the expected balance; reload returned to the overview with that account and balance. The harness also checked the keyless path, auth/security regressions, zero horizontal overflow at 390px, and browser page errors.
- The screenshot of the previous deployed account page showed the register selector, legacy registration, rename/close controls, and transfer/reconciliation features co-located with account creation. This substantiates the clutter acceptance failure, not the reported create failure.

The local synthetic creation path passes, so it does not identify why Paulo’s real attempt failed. Ask for the exact account type, values (amount/date), browser/device, what happened on submit, any visible error, and whether the account exists after reload before assigning a creation root cause. Do not label this a cache or amount-format bug without that evidence.

## UX and behavior changes

- `src/AccountsHub.svelte` is the focused account workflow integrated by `src/App.svelte`.
- Overview: named accounts (including closed accounts) and working balances; a single Add account action. No inline register, transfer form, reconcile form, legacy-ID prompt, technical receipt, or rename/close controls.
- Create: dedicated screen with cancel, account name/type/opening amount/date, native required-field validation, inline validation/API error feedback, and one Create action. Successful create opens that named account and balance, with the category-setup next step.
- Detail: named working balance and activity; transaction/import actions stay contextual. Account settings contain rename and zero-balance close controls.
- Transfer and reconciliation each open a dedicated form from account detail. Reconciliation still previews and requires explicit confirmation of an exact zero-difference snapshot; it does not write ledger adjustments.
- Kept the existing account/API clients, server endpoints, integer-minor-unit amount conversion, revision checks, and append-only ledger contract. No backend or ledger changes.

## Verification

Passed with Nix Node 22.23.4 and Nix Poppler 26.10.0 available:

- `npm test`: independently rerun, 49 files and 276 tests passed.
- `npm run check`: Svelte and API TypeScript checks, 0 errors / 0 warnings.
- `npm run build`: Vite/PWA and API build passed.
- Parent intent-to-added the exact omitted source/test files and rebuilt the Nix package; all 49 files and 276 tests passed in the package too. Earlier partial Nix test counts were not accepted as complete verification.
- `CADDY_PATH=/nix/store/d4p61baj76q5bizwlcwfnwbx8wcbh15p-caddy-2.11.7/bin/caddy CHROMIUM_PATH=/nix/store/na18p2q51z8qybbrmckjcrd1p562xc6s-chromium-156.0.8078.79/bin/chromium node scripts/browser-private-access.mjs`: passed with synthetic temporary SQLite data, no live writes, no page errors, no 390px overflow, and create → named balance → reload coverage.
- Captured and visually reviewed the synthetic 390×844 overview/create/detail and 1440×1000 desktop overview. Captures are explicitly labelled synthetic; see `artifacts/private-access/`.

This was Chromium, not iOS Safari verification. The available Nix Playwright-WebKit package is a MiniBrowser/WPE bundle, not a configured Playwright WebKit browser driver; no iOS claim is made.

## Screenshots

All contain a “SYNTHETIC TEST DATA · NOT REAL FINANCIAL DATA” banner:

- `artifacts/private-access/accounts-empty-phone.png`
- `artifacts/private-access/account-create-phone.png`
- `artifacts/private-access/account-create-error-phone.png`
- `artifacts/private-access/account-detail-created-phone.png`
- `artifacts/private-access/accounts-populated-phone.png`
- `artifacts/private-access/accounts-populated-desktop.png`
- `artifacts/private-access/account-detail-desktop.png`

## Deployment — November 14, 2026

Paulo explicitly requested deployment and ongoing deployment of verified budget-app iterations. Activated scoped closure `/nix/store/3ci6g5fpcbgccv50nya88w4a192zqq5f-nixos-system-cyberspace-26.05.20261031.e3fb79c`, built from `/var/lib/hermes/.local/state/budget-deployments/20261114-accounts/source`. The previous closure `/nix/store/60sd068p4m3ma0rjqd8fnpakja0cmbxx-nixos-system-cyberspace-26.05.20261031.e3fb79c` remains the rollback target. Only the budget package was updated on the previously deployed frozen host source; unrelated repository changes were excluded. Activation restarted the budget API and reloaded Caddy.

Read-only live HTTPS Chromium at 390×844 verified keyless access, the overview without creation/transfer/reconciliation/legacy controls, a separate Add account screen with an enabled Create button, Cancel returning to the overview, and no page errors. Both services are active and no failed units were reported. No live financial writes were performed. Verification script and live screenshots are in the deployment directory.

The reported user-specific creation failure is still unconfirmed. Local synthetic creation and reload pass, but this is not evidence of its root cause or a claim that the user's failure was fixed.
