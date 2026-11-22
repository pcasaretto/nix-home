# Category metadata handoff

## Implemented slice

`src/category-metadata.ts` defines immutable group/category metadata events and a pure projection. It supports group-created, group-renamed, category-created, category-renamed, category-moved, and category-archived events. Stable IDs remain unchanged; ordering is explicit; archived records remain visible. Invalid references, duplicate creations/event IDs, invalid names/order, and edits to archived categories are rejected. Existing category strings in the unified ledger are surfaced as unresolved legacy metadata; no historical events are rewritten and no automatic migration occurs.

Authenticated endpoints: `GET /api/category-metadata` and `POST /api/category-metadata/events`. Metadata events use the existing SQLite append-only events table under a separate `category-metadata` stream, sharing global revision, durable operation receipts/idempotency, triggers, and transaction checks. Writes require the expected global revision and validate references before append. Cross-origin writes are rejected. Reads include unresolved legacy IDs.

## Budget manage UI

Budget includes a category management section using the existing metadata API. It creates named groups and categories with generated stable IDs, renames categories, moves categories between groups or to Unassigned, and archives categories without deleting history. Each mutation sends a unique operationId and the metadata snapshot's expected global revision. A successful response is followed by a metadata readback; an HTTP 409 reports stale metadata and requires explicit refresh. No physical delete action exists. Existing ID-only legacy categories remain visibly unresolved; the explicit mapping action creates metadata using the exact same legacy ID and does not rewrite ledger events.

The budgeting agent does NOT yet receive bounded group ID/name/membership context. Existing proposal UI can exclude manually selected group IDs, and the deterministic server proposal path resolves membership at preview and apply, but natural-language selection/ambiguity clarification is not implemented in this milestone. Do not claim group-aware natural-language budgeting. Proposal membership is authoritative and stale metadata/global revision rejects apply.

No account registry, currency expansion, historical data migration, or financial-event rewrite.

## Tests and verification

UI tests cover group/category creation, exact legacy-ID mapping, category rename/move/archive readback, operation/revision payloads, and stale conflict behavior. Baseline suite was 179 tests; final suite is 183 tests, all passing with Poppler via the package build. `npm run check`, production build/PWA checks, and `nix build .#cyberspace-budget --no-link --print-build-logs` passed. Real-provider/model accuracy and group-context behavior are unverified; group context is explicitly deferred. No provider calls, runtime changes, activation, or deployment were performed.
