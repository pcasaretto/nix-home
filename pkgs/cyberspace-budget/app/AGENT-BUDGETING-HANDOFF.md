# Natural-language budgeting handoff

## Scope

Budget-page assistant entry posts the question and explicit UI context to authenticated `POST /api/unified/proposal/ask`. Conversation is memory-only; no prompts, jobs, or proposal state are persisted. The existing deterministic manual proposal form remains independently usable.

## Safety and behavior

Provider configuration reuses the existing reporting opt-in (`BUDGET_REPORTING_ENABLED=true`, endpoint, model and server-side API key). Disabled/incomplete config returns without making a provider request. The only model tool is `preview_budget_proposal`; there are no database, SQL, network, shell, or mutation tools. Runtime argument keys, tool identity/count, policy, exact selected exclusions, selected reference months, and completeness attestation are constrained. Only exact category IDs can be excluded; group membership is never guessed. Missing month/history confirmation yields focused clarification without a preview. The validated typed request is sent to the existing deterministic `proposeUnifiedBudget` engine, which alone calculates averages, exclusions, funding and eligibility. Result carries request, source revision and authoritative proposal; UI shows the same preview and the existing explicit Apply flow. Agent cannot apply.

## Verification and limitations

Tests use simulated provider tool arguments and the actual proposal engine; the local HTTP provider test demonstrates adapter-to-engine wiring, not natural-language accuracy or real-provider compatibility. Full verification: baseline was 139 tests; final suite is 146 tests across 21 files, `npm run check` reports zero errors/warnings, and production `npm run build` plus PWA verification succeeds. No credentials were looked up and no real external calls were made. Provider remains disabled by default. Durable agent jobs/conversations are deferred.
