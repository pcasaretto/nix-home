# Budget proposal handoff

Implemented as a read-only, deterministic proposal preview in the Budget view.

## Behavior and limits

- Uses average net recorded card-purchase activity for the three consecutive completed calendar months before the target month; refunds are not currently represented by this event model. Complete months with no purchases count as zero. UI requires a user confirmation that history is complete; the application has no import-completeness metadata and cannot independently validate that claim.
- Uses integer minor units and rounds a third-unit remainder to the nearest minor unit (half rounds upward). Existing target-month assignment is replaced, not topped up to the average. Reductions release proposed funds; increases consume them.
- Exclusions are entered as comma-separated explicit category IDs and retain current assignment unchanged. The app has no persisted category/group metadata; excluded IDs are not group membership.
- Proposal shows per-category average, before, after, delta, and source event cursor. `revalidate(currentRevision)` indicates whether the proposal snapshot cursor is still current.
- The domain contract accepts optional explicit funding availability and computes funding requirement/shortfall, but the current app has no validated available-to-assign ledger. UI passes `null`, reports funding as unverified, and always disables Apply. No proposal event is written; no commit endpoint or proposal table exists.
- There is no LLM parser or provider call. The typed `proposeBudget` function is the callable deterministic domain contract; a provider adapter is deferred and unconfigured. No external financial-data calls are made.
- The current projection only supports card purchase spending and assignments as recorded by this foundation. This is not complete cash-envelope, category-group, refund, income, or future-commitment semantics.

## Verification commands

From `pkgs/cyberspace-budget/app`:

```sh
npm test -- tests/budget-proposal.test.ts
npm run check
npm test
npm run build
```

Verified in this change: proposal tests 6 passed; complete suite 40 passed in 5 files; `svelte-check` zero errors/warnings and API TypeScript check passed; Vite frontend and API builds passed.

## Safe next steps

Before enabling application, implement and validate an actual financial ledger for available-to-assign funds, category/group metadata if group selection is desired, month completeness evidence, and replacement assignment/negative-funding semantics. Then add an append-only commit API that revalidates source revision and funding atomically. Keep agent/provider integration separate; any future tool should call this same typed domain contract and must not get direct SQL writes.
