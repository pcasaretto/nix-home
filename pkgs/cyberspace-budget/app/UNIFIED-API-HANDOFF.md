# Experimental unified API foundation

This milestone exposes the existing pure `src/unified-ledger.ts` projection through authenticated API endpoints without changing or removing the legacy card (`/api/events`, `/api/projection`) or cash (`/api/cash/events`, `/api/cash/projection`) endpoints. The unified API is explicitly experimental; it is a projection/append foundation, not a completed budgeting application or a promise of new business semantics.

- `GET /api/unified/events?after=<revision>` returns unified-stream events after the supplied global revision cursor and the repository's global cursor.
- `POST /api/unified/events` accepts `{operationId, expectedRevision, events}`. Revisions are global across persisted streams. It projects the unified stream plus candidate batch before append, and persists immutable events and durable operation receipts atomically.
- `GET /api/unified/projection?asOfDate=YYYY-MM-DD` projects only the unified stream; API envelope metadata is excluded from domain replay.

Existing bearer authentication, JSON content-type, body-size bound, same-origin mutation check, no-cache response headers, and repository idempotency/conflict rules apply. An identical operation retry is resolved by its durable receipt before duplicate event replay; reused operation IDs with changed payloads conflict. Invalid batches are rejected before writes. Corrections remain unsupported and rejected; voiding paid card purchases remains rejected because refund/credit semantics are not implemented. No mutable projection state is persisted.

Integration coverage uses real temporary SQLite databases and exercises the sequence opening 1000, allocate 300, card purchase 100, payment 100, expecting bank cash 900, envelope 200, reserve 0, ready-to-assign 700, liability 0, and expense 100. It also covers stream isolation, retry/restart, stale revision, invalid batch atomicity, authentication, and origin rejection.

Verification: with ephemeral `nix shell nixpkgs#nodejs_22`, focused API integration tests passed (7); full suite passed (7 files, 62 tests); `npm run check` passed with zero Svelte errors/warnings and API TypeScript check; `npm run build` passed (Vite production build and API TypeScript build). The real SQLite integration exercises durable receipt retry across a server restart. This handoff does not claim the full application is finished.
