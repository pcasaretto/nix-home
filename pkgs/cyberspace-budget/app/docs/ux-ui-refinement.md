# UX/UI refinement — Task 0 baseline

Baseline is synthetic and isolated. It loads the exact installed package `/nix/store/vaadsvc7jjkjszyky4r2acwlslwwc988-cyberspace-budget-0.1.0`: frontend from `share/cyberspace-budget/web`, API implementation from `lib/cyberspace-budget/server.js`. It does not use the working source build or the live app URL. Each run creates a fresh SQLite database under `$TMPDIR` (or the private fallback cache), generates a throwaway bearer token, binds API and frontend only to `127.0.0.1`, blocks every browser-originated API write, then removes the database directory.

## Run

From `/srv/nix-home/pkgs/cyberspace-budget/app`, after the production build:

```sh
nix shell nixpkgs#nodejs_22 nixpkgs#chromium -c sh -c 'export CHROMIUM_PATH="$(command -v chromium)" UX_VERIFY_REFINEMENT=1 UX_EXTENDED_MATRIX=1; node scripts/browser-ux-polish.mjs'
```

Optional overrides: `BUDGET_WEB_ROOT` selects the static frontend directory; `BUDGET_API_MODULE` selects an ES module exporting `createApiServer`; `CHROMIUM_PATH` and `PLAYWRIGHT_MODULE` select browser/runtime paths; `TMPDIR` and `UX_POLISH_ARTIFACTS` select private scratch and output locations. `UX_READ_DELAY_MS` bounds API GET delay to 0–5000 ms. `UX_FAIL_READ_PATHS` is a comma-separated set of exact API paths that return synthetic 503 responses. For a frozen before-state, set both web/API paths to the installed package above and leave `UX_VERIFY_REFINEMENT` unset. Defaults use local `dist-web` and `dist/server.js`. The final fixture also adds native spend/income and two deficits so the report totals, row geometry and overspending traversal can be checked.

## Fixture and observations

The seeded isolated ledger has 4 accounts (3 open mixed checking/savings/credit and 1 closed), 12 real metadata groups and 96 categories including a long name, and 18 synthetic imported Register rows with positive, zero and negative-direction values and long payees. The category metadata expected revision is read from the current empty ledger before appending metadata; the emitted JSON reports its resulting revision. Captures have a visible `SYNTHETIC TEST DATA — NOT A REAL BUDGET` banner and are written outside the repository, by default under `$TMPDIR/ux-ui-refinement-baseline`.

The verified baseline command emitted 10 captures: `phone-budget.png`, `phone-activity.png`, `phone-accounts.png`, `phone-account-detail.png`, `phone-entry.png`, and matching `desktop-*.png` at 1440×1000. They are in `/var/lib/hermes/.hermes/cache/scratch/ux-ui-refinement-baseline`. The run reported metadata revision 109, 12 groups, 96 categories, 4 accounts and 18 imported rows at both 390×844 and 1440×1000; no horizontal overflow, browser exceptions or financial writes. The runner visits the mounted Budget, Activity, Accounts and account detail and opens entry. Screenshots and machine-readable results are emitted by the command itself; no baseline screenshots are committed to the repo.

## Coverage limits

The capture is a frozen installed-release before-state, not the latest source tree or deployed-host verification. It is a desktop Chromium browser run, not physical iPhone/PWA or WebKit acceptance. Synthetic imported rows are archived history, not native transaction events; zero is represented as an import row, not an unsupported native zero transaction. Read delays/failures are configurable but are not exercised by default. This task is a compact visual baseline, not a complete audit of report coverage, interaction timing, focus/accessibility, account-detail reachability, save/cancel mutations, uncertain saves, or all empty/loading/error states. Review actual emitted screenshots and results before treating any control as accepted. No changes to product source, existing tests, host configuration, live data or deployment are part of Task 0.
