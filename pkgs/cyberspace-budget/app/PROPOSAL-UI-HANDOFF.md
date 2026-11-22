# Unified proposal UI handoff

The Budget screen provides an explicit target month, last-three-completed-month history confirmation, excluded category IDs, and the supported `top-up-available-to-average` policy. Preview/apply use authenticated server endpoints. Apply requires an eligible preview bound to the current typed request and loaded revision. The bearer token stays in component memory only.

Apply snapshots its complete JSON request in component memory before the first send: typed request, expected revision, operation ID, and server preview. Fetch-level network failure is presented as an unknown outcome, not a failed commit. No retry is automatic; an explicit “Retry same application” sends the exact frozen JSON with the same operation ID. Editing any request field invalidates retry and requires a fresh preview. HTTP 409 clears the preview and retry state and requires a fresh preview. Success clears retry state and refreshes events and projection. No persistent storage is used.

Verification actually run:

- Baseline: `npm test -- --reporter=dot`: 8 files, 82 tests passed.
- Component tests cover same-byte retry after network failure/no automatic retry, edit invalidation and fresh operation ID, explicit HTTP rejection without retry, HTTP 409 without resubmission, and success refresh of events/projection.
- Full test suite: 8 files, 85 tests passed.
- `npm run check`: zero Svelte errors/warnings; API TypeScript check passed.
- `npm run build`: frontend and API builds passed.
- `git diff --check`: passed.
