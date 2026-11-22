# Reporting agent jobs API

This is a durable, reporting-only workflow. It does not implement or claim a durable financial executor. Existing UI natural-language Ask remains synchronous; job consumers may use the typed API below and poll/resume by job ID. UI migration is intentionally not part of this slice.

## Storage and safety

Jobs are append-only SQLite events in the explicit sibling file `${BUDGET_DB_PATH}.agent-jobs.sqlite`, alongside the private ledger database. Configure and protect both files as private application data. No provider credential is included in a job event. Reporting conversations are limited to user/assistant role-content pairs (at most 8 prior messages, 2000 characters each); a question is at most 1000 characters. Credential-like conversation content is rejected. The existing reporting adapter enforces provider endpoint, timeout, read-only typed report tool, and bounded response rules. Provider calls are server-side, bounded, and scheduled outside the HTTP request handler; create responds with 202 before inference completes.

## Endpoints

All `/api/agent-jobs` endpoints require the same `Authorization: Bearer <API_TOKEN>` as the ledger API.

- `POST /api/agent-jobs/reporting` body: `{commandId, jobId, question, context?}`. Returns `{jobId}` with HTTP 202. `commandId` is the durable idempotency key; retry the exact request with the same IDs. A changed payload under that command ID conflicts. This endpoint only creates reporting jobs; there is no monetary tool or write authority.
- `GET /api/agent-jobs` lists reporting job states.
- `GET /api/agent-jobs/{jobId}` returns `{job, events}` including the persisted answer/report or bounded failure details.

A result is reusable by reading the existing completed job; do not create a new command for the same completed answer. For a deliberate rerun, use new command and job IDs.

## Runtime/restart semantics

The event sequence is queued, started, then completed or failed. Disabled provider configuration persists a clear `not-configured` failure and makes no provider request. Provider errors persist a generic failure without raw error text or credentials. A process restart converts any previously started reporting job into an immutable failed/interrupted event. This reports unknown outcome and is never auto-run again: the provider may have completed just before the process died, and no result can be inferred. The user must explicitly create a new job to retry. Completed answers and their conversations survive SQLite reopen. Current UI's reporting Ask has not been switched to polling; consumers can integrate it against this API without pretending active work is resumable.

## Verification

`tests/reporting-jobs-api.test.ts` exercises authenticated HTTP create, simulated local provider completion, idempotent command retry, persisted result after server restart, provider failure, disabled-provider no-call behavior, and unchanged ledger revision. `tests/agent-jobs.test.ts` covers append-only state and SQLite behavior. Run `npm test`, `npm run check`, and `npm run build` in this app. PDF test execution additionally requires `pdftotext` (Poppler) in PATH.