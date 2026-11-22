# Cash API integration handoff

Cash remains a separate foundation from the existing card domain and UI. There is no combined RTA engine or unified card-and-cash projection. The frontend was not changed.

## API

- `GET /api/cash/projection` — authenticated cash-only replay; optional `asOfDate=YYYY-MM-DD`.
- `POST /api/cash/events` — authenticated append request using the existing JSON body shape: `{ "operationId": "...", "expectedRevision": 0, "events": [...] }`. The API assigns the batch operation ID and explicit `stream: "cash"`; a caller-supplied conflicting stream is rejected.
- Existing `/api/events` and `/api/projection` remain card-only endpoints. Card appends continue to default to the card stream.

Cash routes reuse the existing bearer auth, origin validation for mutations, JSON content-type check, body-size cap, and response protections. No parallel auth/API stack was introduced.

## Storage and revisions

The append-only SQLite events table now has explicit `stream` metadata and an indexed `(stream, revision)` lookup. Existing rows migrate to `card`. Event ID uniqueness and the immutable events/receipts triggers remain global. Reads filter by exact stream and order by revision; card endpoints do not expose cash events.

Revisions are global across both streams, not per-stream: `expectedRevision` must equal the maximum committed repository revision, and each appended event receives the next global revision. Receipts report those global first/last revisions. `/api/events` keeps its existing response shape; its cursor is the global revision so card clients can safely append after cash writes. Stream filtering preserves the card projection and event list as card-only.

Append validation replays existing plus candidate cash events before writing. SQLite `BEGIN IMMEDIATE` enforces the revision check and durable idempotency receipt atomically. On a duplicate-event replay failure, the append repository checks the operation receipt first: an exact retry returns its original receipt; changed payload reuse conflicts. Invalid cash batches append no events or receipt.

## Verification (2026-11-09)

- Before implementation: baseline `npm test` — 6 test files, 46 tests passed.
- TDD red: new real-HTTP/temporary-SQLite cash integration test failed because `/api/cash/events` returned 404.
- Final `npm test` — 6 test files, 47 tests passed, including cash opening → income → allocation → spend → projection, conservation balances, restart persistence, duplicate retry, overspend atomic rejection, stale revision, wrong-stream rejection, auth, and cross-origin rejection.
- Final `npm run check` — Svelte check 0 errors/0 warnings; API TypeScript check passed.
- Final `npm run build` — Vite production build and API TypeScript build passed.

No deployment, Nix activation, host changes, credentials, or commits were performed.