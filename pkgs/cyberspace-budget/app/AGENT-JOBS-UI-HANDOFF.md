# Reporting jobs UI handoff

Status: partial implementation; do not treat this slice as complete or deploy it. Package integration and strict jobs-list validation are verified; requested form-level safety coverage and UI lifecycle/reload safeguards remain incomplete.

## Implemented

- Added `src/reporting-jobs-client.ts` for authenticated create/list/read calls. Tokens remain in component memory and are sent only in Authorization headers.
- Replaced the natural-language Reports Ask path with job creation, job listing/selection, saved completed-result display, polling of queued/started work, same-ID retry while the create request remains ambiguous in the current page, and explicit new-job retry for failed jobs.
- Displays the server-persisted answer and authoritative report totals/groups/transactions without recalculating them client-side.
- Local/offline mode still disables Reports navigation and new remote questions.
- Uses the existing `/api/agent-jobs` routes; no API/domain/host configuration changes and no cancellation API.

## Exact verification

- `nix shell nixpkgs#nodejs_22 nixpkgs#poppler-utils -c npm test`: PASS, 26 files / 167 tests. The UI test run has no new form-level tests for reporting jobs; existing UI tests plus client unit tests account for this total.
- `nix shell nixpkgs#nodejs_22 nixpkgs#poppler-utils -c npm run check`: PASS, svelte-check 0 errors/warnings and API TypeScript check passed.
- `nix shell nixpkgs#nodejs_22 nixpkgs#poppler-utils -c npm run build`: PASS, Vite/PWA verification/API build passed.
- Jobs list now requires an explicit `jobs` array with recognized job IDs/statuses; absent or malformed responses raise a visible client error rather than silently becoming empty. The client test mock now uses the documented `{jobs:[...]}` response.
- Targeted intent-to-add was applied only to `src/reporting-jobs-client.ts` and `tests/reporting-jobs-client.test.ts` so Git-filtered Nix sources include these exact files; no commit or broad staging.
- `nix build .#cyberspace-budget --no-link`: PASS after the exact intent-to-add operations.
- The initial plain `npm test` attempt lacked `pdftotext` and failed two unrelated PDF tests. Re-running the full suite in the project's expected Nix shell (`nodejs_22` and `poppler-utils`) passed 26 files / 168 tests; `npm run check` and `npm run build` also passed there.

## Remaining blockers

- Required actual-form tests remain absent: create-to-poll completion, opening saved result, same-ID retry after ambiguous create, explicit new job after failed job, and unmount stopping requests are not verified.
- Component unmount aborts polling controllers, but its `setTimeout` delay is not tracked/canceled. The client wait helper cleans its timer on abort, but the component currently uses a separate polling loop; teardown acceptance is not met.
- Same-ID ambiguous-create retry state is volatile component memory. After reload, no retry is offered based on an unverified persisted snapshot: user must refresh saved jobs and inspect any server-visible job. If the server has not persisted the uncertain request yet, original IDs are lost and safe same-ID retry across reload is unsupported. Do not claim duplicate-safe cross-reload recovery.
- Creation snapshots question text and IDs only in memory today; question edits do not yet invalidate the uncertain retry snapshot. This must be fixed and covered before completion.
- Full requested acceptance is not met. Add form-level behavior/lifecycle tests, invalidate uncertain retries on edits, preserve the explicit reload limitation/notice, and rerun all checks/package build before calling this usable.
