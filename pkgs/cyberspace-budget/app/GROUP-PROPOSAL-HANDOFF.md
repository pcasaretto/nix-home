# Group-exclusion proposal milestone handoff

## Scope completed in this worktree

- `proposeUnifiedBudget` accepts optional group IDs plus a metadata projection. It rejects unknown group IDs, unions group members with explicit category IDs, de-duplicates resolved category IDs, and includes excluded group IDs, resolved IDs, and metadata source revision in its output.
- Group membership for proposal preview/apply is projected from the append-only category-metadata stream at the repository's current global revision. Archived categories are retained in metadata but excluded from group expansion; explicit category exclusions remain literal IDs.
- The Budget UI loads existing metadata on entry to the Budget view and lists actual groups with checkboxes showing name and stable ID. Group IDs are sent with preview/apply; preview rows continue showing category IDs.
- Existing request shapes without group IDs remain valid. The deterministic helper regression covers explicit/group union, de-duplication, exclusion preservation, metadata revision, and unknown group rejection.

## Scope not delivered

- Natural-language proposal adapter is not group-aware. Its schema/context still only accepts category IDs and it does not receive bounded group context; ambiguous/unknown group-name clarification is not implemented. No agent write path was added.
- UI does not yet render resolved category names alongside IDs in the preview; it shows category IDs and group names/IDs in the selector.
- The archive rule is: archived categories are not expanded from excluded groups; direct explicit ID exclusions are preserved. Metadata management remains deferred.
- The executable HTTP fixture covers metadata group/category creation, actual unified cash openings/income, assignments and completed three-month spending. It asserts exact available funds, history samples, averages, excluded and included deltas, post-apply envelope balances, and resulting event count.
- HTTP/temporary SQLite safety regressions cover moved and archived membership between preview/apply (409; unified events unchanged; no receipt), unknown group (400; no writes), group plus explicit category union de-duplication, and exact apply retry after API restart (same durable receipt and no duplicate events).
- Metadata uses the global event revision; any intervening metadata append makes a preview stale, even if unrelated. This is conservative and intentionally validated by exact preview/source revision checks.

## Verification status

- Baseline before this test-first task: 175 tests passed.
- `tests/group-proposal-api.test.ts`: 4 HTTP/SQLite integration tests pass, including both stale metadata variants.
- Full suite: 179 tests pass (175 baseline + 4 integration cases); `npm run check` passes with 0 Svelte errors/warnings; `npm run build` passes including PWA verification and API TypeScript compilation.
- `nix build .#cyberspace-budget --no-link --print-out-paths` succeeds and returns `/nix/store/41d2x3qh6nlp42zk1j97igy94w1wh9zn-cyberspace-budget-0.1.0`. Direct `nix build -f pkgs/cyberspace-budget/default.nix` is not a valid invocation for this function-valued package expression; flake package build is the verified package path.
- No host configuration, dependencies, secrets, activation, deployment, commits, or external systems were changed.