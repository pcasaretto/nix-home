# Durable agent job state — standalone milestone

`src/agent-jobs.ts` implements a small SQLite-backed append-only event stream. `AgentJobStore` is not called by the API, reporting, proposal, or UI paths: it is persistence groundwork only. It does not add worker deployment, model calls, endpoints, or make existing reporting requests asynchronous.

## State contract

Each job starts with `queued`, carrying conversation and question references plus the source ledger revision. Supported transitions are `queued → started → needs-input → answered → started`, `started → proposal-ready → approved → completed`, with `failed` or `canceled` available from nonterminal states. `started` may also reach `proposal-ready`; terminal states cannot transition. Every command includes a command ID and expected per-job revision. Exact retries return the original event; reusing an ID for changed content conflicts. Stale revisions and illegal transitions write neither event nor receipt.

Question/answer/proposal identifiers remain in event payloads; the reducer exposes the current references, status, and job revision after reopening SQLite. Proposal-ready state records its digest and source revision. Approval must match that exact proposal ID, digest, and revision. This event is evidence of approval for that proposal snapshot only; it grants no execution capability and does not authorize arbitrary commands.

The append-only event and command-receipt tables have SQLite UPDATE/DELETE rejection triggers. There is no retention/deletion API: records are retained indefinitely by this module. Any future retention or archival policy must be explicitly designed as a separate auditable mechanism, not implemented by mutating these tables. Provider credentials, API keys, authorization values, and tokens are rejected from payloads and must remain in server configuration, never job state.

## Crash and money-safety boundary

Reopening reconstructs a job left in `started`; this module does not automatically resume or reapply work. It contains no monetary executor. If a future worker is added, it must consult existing operation receipts as the final authority before considering a money operation complete or retryable. Job state or approval alone must never trigger a monetary command; an uncertain outcome must be reconciled against the operation receipt, not blindly replayed. Cancellation after completion is rejected and is not a rollback; corrections require a separately validated compensating operation.

## Verification

`tests/agent-jobs.test.ts` uses actual temporary SQLite files and close/reopen cycles. It covers durable reconstruction, duplicate idempotency and payload conflict, stale revision with no write, illegal transition, stale and exact approval binding, completed-job cancellation rejection, credential rejection, and SQL UPDATE/DELETE triggers. The module is standalone and is not yet integrated with API requests or existing operation receipt lookup.
