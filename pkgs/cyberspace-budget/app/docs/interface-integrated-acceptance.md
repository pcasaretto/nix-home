# Integrated browser acceptance — Astra interface

## Result

Integrated acceptance passed against the built application in Chromium, served by a temporary loopback Caddy proxy and a real temporary SQLite-backed API. The journey started with an empty database and used only generated test records; no live budget database, credentials, deployed host, or financial account was accessed or changed.

The run used the declared Nix toolchain (Node 22, Poppler, Chromium, Caddy). The repeatable entrypoint is `scripts/browser-private-access.mjs`; it also retains the private-peer and proxy/API security checks.

## Browser journey and verified outcomes

- Opened fresh keyless/private-network UI with no account seed; no access-key prompt was present.
- Created “Browser checking” with opening balance `1000.00` through the App. Reloaded, reopened Accounts, and confirmed its visible balance was `975.00` after the later synthetic expense.
- Created the “Essentials” group and “Food” category in the App, moved Food into Essentials, and assigned `100.00` through the focused Assign money route.
- Saved an Activity expense for Food from Browser checking for `25.00`; after reload the App showed exactly one expense row. Read the actual API/SQLite-backed state: exactly one `cash-spend` event, amount 2,500 minor units, category ID matching Food; account balance 97,500; Ready to Assign 90,000; Food available 7,500. These values were asserted from API responses, not inferred from screenshot text.
- Opened Add transaction from Browser checking’s account details and asserted the focused form heading and preselected account ID.
- Opened Reports and asserted its natural-language report screen was reachable. No reporting provider was configured or invoked.
- Captured Budget, Accounts, and Activity at 390×844 and 1440×900. The 390px Budget run asserted no horizontal overflow and that the final category row ends above fixed navigation.
- Inspected all six final App screenshots. The mobile worksheet now spans its actual content width within the App’s 16px shell gutters (instead of ending early at x≈326); the row stays above navigation. Account name/balance are legible, Activity shows the named expense without account/allocation system-event clutter, and primary actions remain distinct.

Screenshots (all show a synthetic-data banner):

- `docs/screenshots/integrated-app/integrated-budget-390.png`
- `docs/screenshots/integrated-app/integrated-budget-1440.png`
- `docs/screenshots/integrated-app/integrated-accounts-390.png`
- `docs/screenshots/integrated-app/integrated-accounts-1440.png`
- `docs/screenshots/integrated-app/integrated-activity-390.png`
- `docs/screenshots/integrated-app/integrated-activity-1440.png`

## Access-boundary checks

The same browser script verified Caddy adapt and validate, denied-peer requests despite spoofed `X-Forwarded-For`, `X-Real-IP`, and `Forwarded`, the backend’s bearer requirement, proxy replacement of a deliberately wrong browser bearer, cross-origin/cross-site writes rejected by the API, keyless account creation and idempotent exact retry, and manual token mode. No token appeared in browser-rendered HTML/storage. The runner reported zero uncaught page errors and zero live financial writes.

## Activity uncertain-save handling

A new App-level regression test simulates a rejected/lost Activity save response, attempts a second submission, and asserts no second write is sent until Activity has been refreshed and reviewed. A separate test confirms that a server-accepted write followed by a failed list refresh stays in the Activity form, clearly reports that the transaction was saved but the list is stale, and blocks another POST. An epoch guard also prevents a refresh that began before a save from clearing the review-required state when that older refresh completes afterward. These uncertain-outcome paths are covered by UI unit regressions, not by injecting transport failures into the integrated browser run.

## Verification

Run in the app directory:

```sh
nix shell nixpkgs#nodejs_22 nixpkgs#poppler-utils nixpkgs#chromium nixpkgs#caddy -c sh -c 'export CHROMIUM_PATH="$(command -v chromium)" CADDY_PATH="$(command -v caddy)"; npm test && npm run check && npm run build && node scripts/browser-private-access.mjs'
```

Verified output:

- Vitest: 53 test files, 296 tests passed (two additional Activity regressions; no reduction from the prior 294).
- `svelte-check` and API TypeScript check: 0 errors, 0 warnings.
- Production frontend/API build and PWA build verification: passed.
- Integrated Chromium/Caddy/temporary-SQLite journey and access checks: passed; 6 responsive screenshots; `mobileOverflow:false`, `pageErrors:0`, `liveFinancialWrites:0`.

## Scope and remaining limits

This is a local synthetic acceptance fixture, not deployment acceptance. It does not establish the live host’s current activation, public/private reachability, real user financial state, a configured external reporting provider, physical iOS rendering, or an existing installed PWA’s update behavior. Reports navigation was checked, not model-backed report completion. The uncertain Activity transport failure was simulated by the UI regression test rather than by the browser fixture. No deployment or Nix host files were changed.
