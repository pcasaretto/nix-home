# Bank browser acceptance

Run from `pkgs/cyberspace-budget/app` after `npm run build`:

```sh
nix shell nixpkgs#chromium nixpkgs#nodejs_22 nixpkgs#poppler-utils -c sh -c 'export CHROMIUM_PATH="$(command -v chromium)"; node scripts/browser-bank-smoke.mjs'
```

This is a real Chromium journey against the production Vite preview and a separately started loopback API with a temporary SQLite database and random bearer token. Browser API requests are proxied same-origin to that API; no routes are mocked and no expected account or event records are injected. The runner removes the database directory and stops both child processes in `finally`.

The UI creates Daily Bank checking ($1,000.00) and Reserve savings ($500.00), both dated 2026-01-01, then transfers $150.00 on 2026-01-15 through the named transfer form. It reads account state only from GET `/api/accounts` and resolves generated event IDs from the actual unified event API. Assertions require working balances $850.00/$650.00, total bank cash $1,500.00, income and expense both zero, and the checking register's +$1,000.00 opening and -$150.00 transfer.

For cutoff 2026-01-31, the UI explicitly reviews the checking opening and outgoing transfer, attests complete history, previews a $850.00 closing with $0.00 difference, asks for explicit approval confirmation, and saves a receipt. After reload and token reentry, the named account, balances and same saved receipt remain, with no duplicate money effect. A second UI preview at $849.00 must show a mismatch error, keep Approve disabled, and leave the saved receipt count unchanged.

Screenshots are synthetic test data only: `artifacts/bank-browser-acceptance/bank-register-desktop.png` and `bank-register-phone.png`. The phone screenshot is a desktop Chromium viewport at 390×844, not a physical iOS device test. This is manual statement-review evidence in the application; it does not verify a bank or cleared transactions.
