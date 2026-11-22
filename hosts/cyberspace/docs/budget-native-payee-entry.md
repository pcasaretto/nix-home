# Native transaction payee entry — November 17, 2026

Deployed under standing budget-scoped authorization.

- Active system: `/nix/store/fbs043xl46xb8hpkgx45862gxxh8yy9y-nixos-system-cyberspace-26.05.20261031.e3fb79c`
- Package: `/nix/store/95jcmr2xsy8n63jrzliq3q5lc0c9y9l9-cyberspace-budget-0.1.0`
- Previous system: `/nix/store/1fkwmf3mz3nlhn7crpchbpaslh4j6szc-nixos-system-cyberspace-26.05.20261031.e3fb79c`
- Frozen source/evidence: `/var/lib/hermes/.local/state/budget-deployments/20261117-payee-entry/`

## Delivered

Optional Payee row in the amount-first modal, before account/category. Search saved native and imported payees, select a previous name, or add a typed name. Back/Escape preserves the transaction draft; clear selection is available. Name is trimmed and stored in the same immutable income/cash-spend/card-purchase event, not a separate financial operation. Activity and account registers show native payees after reload. Existing events without payees retain their fallbacks. No Nearby/location, transfer/payment shortcuts or split spending were added.

The authenticated `/api/payees` lookup returns bounded names only; no raw history is sent to construct the picker. SQL validates JSON string type, and lookup streams eligible names with case-insensitive literal matching and deduplication. The initial correlated implementation measured roughly 1.5 seconds per lookup on synthetic scale; the reviewed streaming implementation measured 2 ms initial, 95/41 ms filtered and 31 ms no-match on 17,500 synthetic Register rows. These are fixture measurements, not physical-device performance guarantees.

## Independent verification

- Local and Nix-packaged checks: 61 test files, 325 tests; zero Svelte/TypeScript errors or warnings; production/PWA build passed.
- Schema and real HTTP/SQLite: optional legacy events; all three event types; invalid/unsupported fields; stored names; restart and identical retry; changed-payee operation-ID conflict without duplicate economic effect; imported names beyond first page, Unicode folding, literal metacharacters, auth and bounds.
- Added red/green regressions for stale response during debounce, picker focus trap/keyboard/Escape, and JSON object/array history values masquerading as text.
- Actual synthetic Chromium/Caddy: payee creation/select/clear/back with no write until Save, exact 2,500-minor-unit expense, payee visible in Activity and account detail after reload, saved native suggestion reused, long-name/money geometry, mobile/desktop screenshots. Prior overspending partial/full coverage and all existing money/security assertions retained. Screenshot count is derived from captures, not a manual total.
- Inspected `docs/screenshots/integrated-app/payee-picker-390.png` and `payee-picker-1440.png`, both labelled synthetic.
- Existing live ledger replay matched privately before and after activation. Live read-only browser exercised real previous-payee search/selection/cancel with no financial writes or page errors. No private names were written to public fixtures, screenshots, logs or this document.
- Exact new closure/package read back; budget/Caddy active, JSON health alive, direct unauthenticated payee lookup 401, restart count zero. Only budget restart/Caddy reload in dry activation; source comparison showed no changes outside budget package. Flake no-build check passed with existing warnings.

No financial database replacement, migration or backup was performed; existing transactions/balances unchanged. Physical iOS keyboard behavior remains unverified. After new events with payees are recorded, old code that rejects the optional field is not a safe blind rollback; retain compatible forward fixes and immutable data.
