# Cash ledger module handoff

This is a small, independent, pure append-only cash-envelope replay in `src/cash-ledger.ts`, with focused tests in `tests/cash-ledger.test.ts`.

It is NOT integrated with the existing budget domain, API, frontend, or persistence. It has no card or future-assignment semantics. Cash spend overspending is rejected, not deferred.

The projection processes valid events in effective-date order, preserving append order for ties; an optional date cutoff excludes later events. Account balances and category envelopes are returned with total cash, ready-to-assign cash, income, and expenses. Openings and income add cash; only income counts as income. Allocation moves available cash to/from envelopes. Funded cash spending lowers cash and its envelope. Transfers only move cash between accounts. Positive envelope balances carry across dates by remaining in the projection.

Run focused tests with `nix shell nixpkgs#nodejs --command npm test -- --run tests/cash-ledger.test.ts`; run repository checks with the same shell and `npm test`, `npm run check`, and `npm run build`.
