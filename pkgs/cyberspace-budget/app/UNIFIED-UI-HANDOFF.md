# Unified ledger UI handoff

The app now has a selectable Unified ledger workspace alongside an explicitly read-only Legacy card workspace. Each reads only its own API stream; legacy values are never included in unified totals. The unified workspace is the only one with write controls.

Unified Budget displays total and per-account bank cash, Ready to Assign, envelope balances, card liabilities, reserves, calculated reserve gaps, and uncategorized purchase IDs independently. Transactions provides forms for cash opening, income, signed allocation, cash spending, card purchase (categorized or uncategorized), card payment with explicit source bank, categorization, and purchase void. The domain/API remain unchanged. Existing purchases are selectable for categorize/void; card purchase void options are withheld where that card has payment events. Amount corrections are disabled and documented as unsupported.

The client uses only `/api/unified/events?after=0`, `/api/unified/projection`, and `POST /api/unified/events`. It passes the global cursor as `expectedRevision`, a fresh operation ID per submission, and a single event in the request's `events` array. A 409 is shown as a conflict; the UI refreshes authoritative unified data but does not replay the write. Authentication failures are surfaced. The bearer token remains component memory only. Amount entry is decimal major-unit text, parsed to integer minor units with `BigInt`; display is an unlocalized decimal with no assumed currency symbol. Openings do not contribute to income and card payments do not contribute to expense, as determined by the existing projection.

Limitations: this is an online local UI over the experimental API foundation, not production browser authentication, reconciliation, or accounting advice. The API bearer token is not suitable for exposure on an untrusted network. No offline/PWA support is claimed. Corrections, refunds, card payment allocation automation, account management, currency configuration, and date selection are not implemented. The legacy workspace is read-only; no migration/import or historical blending occurs.

Run from this directory (Node 22):

    npm test
    npm run check
    npm run build

For local use, start the API with explicit `API_TOKEN` and `BUDGET_DB_PATH`, then `npm run dev`; Vite binds to 127.0.0.1 and proxies API requests to 127.0.0.1:3000 by default. If that port is occupied, set `BUDGET_API_PORT` to the API's chosen port for Vite (for example, 3015). Use a private local secret mechanism for real credentials; do not put tokens in source or this handoff.

UI tests cover the exact unified submission envelope and event payloads for all supported form types, integer amount conversion, stale revision behavior/no auto-resubmit, authentication-token storage behavior, and projection display. The complete suite passes: 7 files, 70 tests; `npm run check` reports zero Svelte diagnostics and the API TypeScript check passes; `npm run build` completes for frontend and API. Local HTTP smoke against a fresh temporary SQLite DB returned frontend 200, API health 200, unauthenticated unified read 401, authenticated unified events/projection 200, and an empty event stream/projection (no generated sample data). A real browser attempt was made; Chromium cannot start in this NixOS environment because its generic dynamically linked executable lacks a compatible interpreter. Browser QA is therefore not claimed; component tests and localhost HTTP smoke were verified instead.
