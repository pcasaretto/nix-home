# Frontend handoff — Cyberspace Budget

This is an online-only Svelte 5 + TypeScript browser SPA in this package. It uses the existing append-only event API; it does not add or change the domain/accounting rules. Navigation includes Budget, Transactions, and Reports. The current foundation supports category assignment events, card-purchase entry, categorization corrections, and void corrections. Saves send the current stream revision and a fresh operation ID; failed saves show API/validation/conflict errors rather than success. The bearer token is typed by the user and held only in component memory; it is not written to localStorage, a URL, or an application data store.

Current limitations are important: this is not a complete cash budget or account register. It supports only the existing narrow credit-card projection and one illustrative card ID. There is no income/Ready to Assign, bank/cash/savings account balance, full category/month carryover, transaction edit/split/transfer, refunds, reconciliation, complete reporting, configured currency, multi-account setup, production browser authentication/session lifecycle, or local-first/outbox sync. USD labels are illustrative, not a currency setting. Card funding-gap and uncategorized alerts are independent. The Reports visual is a basic accessible card-funding summary, not a general ledger report. No offline sync or PWA behavior is claimed or implemented.

The API bearer token is a foundation mechanism, not safe production browser auth. Do not expose this API/token flow on an untrusted network. A production app needs a reviewed same-origin authenticated session design. Use synthetic data for UI testing; no real financial data was introduced.

Commands (from this directory, with ephemeral Nix Node 22):

    nix shell nixpkgs#nodejs_22 -c npm ci --ignore-scripts
    nix shell nixpkgs#nodejs_22 -c npm run check
    nix shell nixpkgs#nodejs_22 -c npm test
    nix shell nixpkgs#nodejs_22 -c npm run build
    nix shell nixpkgs#nodejs_22 -c npm audit
    nix shell nixpkgs#nodejs_22 -c npm run dev

The Vite dev server binds to 127.0.0.1 and proxies `/api` and `/health` to `http://127.0.0.1:3000`. Start the existing API separately, using an actual runtime secret only in an approved local secret mechanism:

    API_TOKEN='<runtime token>' BUDGET_DB_PATH='<private database path>' npm run start:api

The frontend production output is `dist-web/`; the API TypeScript build stays separate in `dist/`. The browser bundle must not include server/SQLite modules. `npm run build` builds both targets sequentially. Do not serve `dist/` as the website.

Verification in this milestone: `npm test` passes 30 tests across the three prior suite files and the new component-to-API UI tests; `npm run check` and `npm run build` pass. An HTTP smoke on the production preview returned frontend 200, API health 200, unauthenticated API 401, authenticated API 200; the fetched browser JS had no SQLite/server module references. A real browser run was attempted but could not start because the installed Chromium binary is not runnable on NixOS; UI verification is therefore jsdom plus HTTP smoke, not real browser QA. `npm audit --audit-level=low` reports three low-severity findings in the Svelte Vite plugin's `deepmerge` dependency (`<=4.3.1`); npm reports no available fix. Svelte and Vite had fixable higher-severity findings and were updated within their pinned compatible versions. No force audit fix was used.
