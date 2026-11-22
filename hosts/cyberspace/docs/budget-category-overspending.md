# Category overspending — deployed November 17, 2026

## Scope and behavior

User-authorized budget-only update under standing deployment permission. Record cash spending despite an underfunded category; category Available becomes negative and remains visible after reload. Cover it with later append-only allocations, including partial cover. Actual bank-balance, identity, positive/safe amount, conflict and idempotency checks remain enforced. Negative category availability cannot manufacture funding for another category or card reserve. Issuer-credit budget assets remain distinct from bank cash. No transaction was automatically resubmitted.

## Deployment identity

- Active closure: `/nix/store/1fkwmf3mz3nlhn7crpchbpaslh4j6szc-nixos-system-cyberspace-26.05.20261031.e3fb79c`
- Package: `/nix/store/3lcfzx9vjcnmxbvwfs7fmz221485m4xf-cyberspace-budget-0.1.0`
- Previous closure: `/nix/store/0gk9li3x1lji6j55hjvzm3fbd9kbs9h2-nixos-system-cyberspace-26.05.20261031.e3fb79c`
- Frozen source and evidence: `/var/lib/hermes/.local/state/budget-deployments/20261117-overspending/`
- Snapshot inherited previous frozen host configuration; comparison found no changes outside `pkgs/cyberspace-budget`. Unrelated dirty host changes were not deployed.

## Independently executed acceptance

- New unified HTTP/SQLite regression fails against the previous frozen source (400 instead of expected 201), passes against the candidate. It verifies negative availability, process restart, exact retry without another event/receipt, changed-operation conflict, account/amount failures without writes, partial and full cover, and immutable original expense.
- Local and Nix-packaged suites: 58 files, 311 tests passed. Svelte/TypeScript: zero errors/warnings. Production/PWA build passed.
- Synthetic Chromium/Caddy: original regular expense journey retained; separate overspend saves 125.00 against 100.00 assigned, displays -25.00 after reload, covers 10.00 then 15.00, and reloads at 0.00. Exactly one expense; no extra spending from corrective funding. Confirmed final bank cash and RTA 875.00, expense total 125.00.
- Funding regressions combine negative category, positive category and actual positive card reserve; accept exact free-cash boundary and reject one minor unit above. Partial deficit coverage and release remain possible during aggregate shortfalls.
- Inspected synthetic phone screenshot `docs/screenshots/integrated-app/synthetic-overspent-budget-390.png`: visible red negative availability and review action, no action/navigation overlap.
- `nix flake check --no-build` passed for compatible system; existing deprecation/untrusted-flake-setting warnings remain. Dry activation scoped to budget restart and Caddy reload.
- Activation read-back: exact new closure/package active, budget and Caddy active, budget restarts 0, JSON health alive, unauthenticated direct backend projection 401.
- Live read-only browser smoke: Budget, amount-first entry, cents formatting, cancel/origin, no horizontal overflow/errors; zero financial writes. Existing live events replay identically under the candidate before and after activation. No balances/events exported into public artifacts, no financial database replacement or migration.

## Rollback boundary

The previous code rejects category-overspending events. Once new allowed events are recorded, blindly reverting to that code may make the ledger unreadable. Preserve append-only data and use a compatible forward fix; do not delete events to enable rollback. Physical iOS keyboard/PWA behavior is not newly claimed verified.
