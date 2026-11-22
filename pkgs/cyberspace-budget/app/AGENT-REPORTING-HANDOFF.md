# Natural-language reporting adapter handoff

## Scope and behavior

The Reports view now includes an optional conversational reporting adapter. The server exposes authenticated `GET /api/unified/report/status` and `POST /api/unified/report/ask`. The existing deterministic `GET /api/unified/report` remains available independently.

The adapter accepts one question (1–1,000 characters) and at most eight prior user/assistant messages (2,000 characters each). Conversation history exists only in browser memory; it is not persisted. The provider receives the question/context and, after a valid tool call, the bounded deterministic report. The provider tool schema exposes exactly one function: `query_budget_report`. Its arguments are run through the existing strict `validateReportQuery` and `buildReport` implementation. Report figures, revision, filters, rows and source transaction IDs come from that deterministic engine. The provider's prose is presented as non-authoritative; the UI shows the authoritative figures and record drilldown separately.

No write tools, SQL, shell, model-selected URLs or model-selected fetch destinations are implemented. The provider destination is operator configured. Requests reject redirects, use two bounded calls (12 seconds maximum per call by default), at most 400 output tokens per call, a 256 KiB outgoing JSON limit and a 128 KiB provider-response limit. The report engine caps results at 500 rows. Question/context inputs and output explanation are also bounded. Ledger content and prior conversation are explicitly treated as untrusted data, not as instructions or authorization.

## Operator startup configuration

Natural-language reporting is disabled unless `BUDGET_REPORTING_ENABLED=true`. Configure all of these in the API process environment to enable it:

- `BUDGET_REPORTING_ENABLED=true`
- `BUDGET_REPORTING_ENDPOINT=https://<operator-approved-provider>/v1`
- `BUDGET_REPORTING_MODEL=<operator-selected-compatible-model>`
- `BUDGET_REPORTING_API_KEY=<server-side provider credential>`

The adapter appends `/chat/completions` unless the configured path already ends with it. Use HTTPS for a real provider. Plain HTTP is accepted only for loopback development/test endpoints. The endpoint, model and key must come from the operator's deployment environment; do not use this development account's OAuth or credentials. Keep the API key server-side and out of browser bundles/logs. An incomplete or disabled configuration reports “not configured” and makes no provider request. Existing `API_TOKEN` and `BUDGET_DB_PATH` startup requirements are unchanged.

## Security and data handling

Enabling this feature explicitly permits the question, supplied bounded prior conversation, and the bounded ledger report needed for the tool explanation to be processed by the configured external provider. Review the provider's retention, training and regional processing terms before enabling it with real financial records. There is no automatic source-data minimization beyond the report's existing filters and 500-row cap; use narrow filters in the question/report contract. This feature does not establish completeness of the ledger or infer unrecorded activity.

The provider is not trusted to select data or compute totals. Tool-call count, type, function name and JSON arguments are checked; unsupported functions, malformed requests and mutation attempts fail closed. Provider response redirects are rejected. Conversations disappear on reload and are not durable agent jobs; durable jobs, persistence, background execution, cancellation and recovery are explicitly deferred.

## Verification and limitations

Tests use a clearly simulated local HTTP provider, not a real model or deployed credential. They exercise the two-request tool loop, deterministic report calculation/citations, invalid and mutation tool rejection, malformed arguments, and request timeout. The no-configuration API path is covered and returns without external requests. These tests establish adapter policy and deterministic wiring only; they do not establish real-provider compatibility, answer quality, factual prose, or real financial-data safety. Evaluate a chosen provider/model with representative data and adversarial prompts before deployment. No real-provider success claim has been made.
