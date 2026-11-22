# YNAB replacement — November 16, 2026

Authorized by Paulo: replace existing budget data with supplied YNAB export; no additional backups. Cutover completed after isolated assembly, independent source-row validation, packaged tests, and mobile/desktop candidate browser checks.

- Activated closure: `/nix/store/8kd420dbamz3w7br0a2s4afmnmkk6x2l-nixos-system-cyberspace-26.05.20261031.e3fb79c`.
- Previous code closure: `/nix/store/bpg34gs5142ar140x5a8mf9kgx7hkprm-nixos-system-cyberspace-26.05.20261031.e3fb79c`. Old code alone is NOT a rollback for the new database schema.
- Frozen scoped source: `/var/lib/hermes/.local/state/budget-deployments/20261116-ynab/source`. Previous deployed host source plus budget package only; unrelated dirty host changes excluded.
- Private source, manifest, independent checks, cutover and read-only live verification: `/var/lib/hermes/.local/state/budget-imports/60162aa4638fd49d/`. No source financial records belong in Git or Nix store.
- Active database set: `/var/lib/cyberspace-budget/budget.sqlite`, `budget.sqlite.agent-jobs.sqlite`, `budget.sqlite.import-history.sqlite`. The history sibling is required persistent data, not a disposable cache.

The live ledger contains one imported baseline anchored November 15, 2026, with named current cash/card/tracking accounts, category availability and card reserves. Imported historical rows are immutable read-only source history, not fabricated native ledger events; they do not double-count baseline balances. Future native operations append normally. Closed-account history is retained, with names and closure evidence in the private manifest; unknown historical account types are not invented. Historical rows are not editable via native correction operations.

Verification: 304 tests / 56 files in local and Nix package checks; clean type checks and production/PWA build. Independently compared every raw and normalized imported row with staging and source archive identity: 17,049 Register + 12,078 Plan rows. Latest month contains 99 raw Plan rows and 98 distinct identical-deduplicated state rows; original rows are all retained. Eleven active account balances matched screenshot evidence and register net totals. Current ordinary envelopes and card reserves match the verified candidate.

Live HTTPS read-back verified all history pages/counts, all active account balances/types/names, baseline source identity, no former native event, and category/reserve projections. Real Chromium verified Activity pagination to 200 rows and November Plan display of 99 source rows, without horizontal overflow or page errors. Both services active; no failed units. Verification made no live financial writes. No further backup was created. Physical iOS lifecycle remains unverified.
