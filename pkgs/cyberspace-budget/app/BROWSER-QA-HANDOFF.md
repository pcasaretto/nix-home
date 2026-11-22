# Browser QA handoff

Status: funded real-browser smoke verified; fixture entries are submitted through the rendered unified-ledger form.

Verified in this milestone:

- `npm run browser:smoke` passed using Nix Chromium 156.0.8078.79 and Node 22.23.4 via `nix shell nixpkgs#chromium nixpkgs#nodejs_22 -c sh -c 'export CHROMIUM_PATH="$(command -v chromium)"; npm run browser:smoke'`. The runner proxies same-origin browser API calls to its temporary API process without forwarding the browser Origin header, matching the API's same-origin protection while testing the production preview.
- The smoke loaded the actual app in Chromium, entered a generated test API token, authenticated, and clicked the rendered `Unified ledger` control (accessible name `Unified workspace`). It asserted the empty unified register: bank cash `0.00`, Ready to Assign `0.00`, no envelope balances, no card reserves/liabilities, and `0 open` uncategorized items. No uncaught page errors occurred.
- Verified screenshots: `artifacts/browser-smoke/empty-desktop.png` (1440×1000 viewport) and `artifacts/browser-smoke/empty-phone.png` (390×844 viewport).
- Funded fixture verified on Budget: bank cash `900.00`, food envelope `200.00`, reserve `0.00`, liability `0.00`, Ready to Assign `700.00`. Deterministic Reports view verified expense `100.00` (card payment excluded as a transfer). Funded screenshots: `artifacts/browser-smoke/funded-desktop.png` and `artifacts/browser-smoke/funded-phone.png`.
- `npm test` passed: 20 files, 137 tests. `npm run check` passed with zero errors/warnings. `npm run build` passed, including production PWA artifact verification and API compilation.

The smoke submits cash opening 1000, food allocation 300, card purchase 100, and card payment 100. It navigates to the exact Budget and Reports buttons before checking their summaries. Still deferred: CSV/reconciliation/proposal workflows, offline cache sync, and service-worker install/offline navigation. Each smoke attempt starts temporary localhost API/preview processes and a temporary database, then closes/removes them in `finally`.
