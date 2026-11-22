# Budget API handoff

This is a localhost-only API foundation, not a completed application or final browser authentication design. It uses a single explicit bearer token (`API_TOKEN`); do not expose this token API directly to browsers as session authentication. The intended future design requires server-side sessions, CSRF protections, and a secure same-origin proxy.

Start from this directory with `API_TOKEN='a-runtime-secret' BUDGET_DB_PATH="$PWD/budget.sqlite" npm run start:api`. `PORT` is optional (default 3000); the listener binds only to 127.0.0.1. Supply a real runtime secret through a secret manager in deployment; never put it in source or the Nix store.

GET /health is unauthenticated liveness. Authenticated GET /api/events?after=0 returns events after the revision cursor. Authenticated GET /api/projection?month=YYYY-MM returns a projection (month optional). Authenticated POST /api/events accepts `{ "operationId": "...", "expectedRevision": 0, "events": [...] }`. Events are validated individually and as a complete prospective projection before atomic append; repository transaction serialization enforces expected revision under concurrent writers. Exact retries return the durable original receipt.

Requests default to a 256 KiB maximum. Sensitive responses use no-store. Cross-origin mutations are rejected. There is no arbitrary SQL endpoint. The API is not deployed, provides no browser login/session lifecycle, rate limiting, multi-user authorization, or production reverse-proxy configuration.
