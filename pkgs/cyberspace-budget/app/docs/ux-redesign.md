# Budget UX slice

## Flow

- Locked sessions open on a focused welcome and access-key form. The key remains in memory and is cleared on reload.
- After unlock, the unified workspace is selected by default. With no bank accounts, the Budget screen presents the bank-first three-step setup and a single Add bank account action.
- Account creation is focused in Accounts. Checking is the default; account details, legacy registration, transfer, and reconciliation remain separate actions. The account list uses human-readable names and the register retains its existing working-balance caveat.
- Budget presents bank cash, card credit as a separate asset, total budget assets, Ready to Assign, and Assign money. Category setup, assistant suggestions, and proposal review remain available as secondary disclosures. The bank breakdown now wraps and uses readable contrast rather than concatenating inline account balances.
- Settings and advanced workspace controls remain separate from the normal first-run path.
- Service-worker update notification is sent only while installing a worker when an active worker already exists. First activation no longer announces an update. No `skipWaiting`, forced reload, or pending-data bypass is introduced.

## Verification

Executed in the Nix shell with Node.js 22.23.4, poppler-utils 26.10.0, and Nix Chromium 156.0.8078.79:

- `npm test`: 46 files, 263 tests passed.
- `npm run check`: Svelte check reported zero errors and warnings; API TypeScript check passed.
- `npm run build`: Vite build, PWA artifact verification, and API build passed.
- `node scripts/browser-bank-smoke.mjs`: real Chromium synthetic journey passed first-run, checking/savings account creation, linked transfer, reconciliation approval, reload persistence, and mismatch approval blocking. No browser errors were reported. The existing financial assertions were retained.
- Browser captures reset the viewport scroll position before each screenshot and assert no horizontal overflow at 390×844 and 1440×1000.

## Screenshots

Synthetic local test data only; no live account data. Absolute paths:

- Locked: `/srv/nix-home/pkgs/cyberspace-budget/app/artifacts/bank-browser-acceptance/locked-phone.png`, `/srv/nix-home/pkgs/cyberspace-budget/app/artifacts/bank-browser-acceptance/locked-desktop.png`
- Welcome: `/srv/nix-home/pkgs/cyberspace-budget/app/artifacts/bank-browser-acceptance/welcome-phone.png`, `/srv/nix-home/pkgs/cyberspace-budget/app/artifacts/bank-browser-acceptance/welcome-desktop.png`
- Add account: `/srv/nix-home/pkgs/cyberspace-budget/app/artifacts/bank-browser-acceptance/add-account-phone.png`, `/srv/nix-home/pkgs/cyberspace-budget/app/artifacts/bank-browser-acceptance/add-account-desktop.png`
- Accounts: `/srv/nix-home/pkgs/cyberspace-budget/app/artifacts/bank-browser-acceptance/populated-accounts-phone.png`, `/srv/nix-home/pkgs/cyberspace-budget/app/artifacts/bank-browser-acceptance/populated-accounts-desktop.png`
- Budget: `/srv/nix-home/pkgs/cyberspace-budget/app/artifacts/bank-browser-acceptance/populated-budget-phone.png`, `/srv/nix-home/pkgs/cyberspace-budget/app/artifacts/bank-browser-acceptance/populated-budget-desktop.png`

## Limits

This is a frontend/local synthetic-browser verification only. It does not verify a physical iOS device, external bank connectivity, production deployment, or live user data. No financial calculations or API behavior were changed.