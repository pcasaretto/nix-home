# CSV card-import review UI handoff

The Transactions view now includes a card CSV review flow over the existing authenticated `/api/unified/import/csv/preview` and `/api/unified/import/csv/apply` routes. It accepts a user-selected file, explicit date/amount/description column names, card account ID, and optional category. Input is capped at 1 MB in the browser, decoded with fatal UTF-8 handling (FileReader fallback for environments without `File.arrayBuffer()`), and sent only to the same-origin API. The UI renders server source SHA-256, source revision, row line evidence, candidate date/amount and row issues. All rows with issues or missing candidates disable Apply. The visible label explicitly says imports are not reconciliation.

Applying sends the exact server preview and request with its source revision and a fresh operation ID. Successful application refreshes unified events and projection. A duplicate-source 409 has friendly no-duplicate wording; a revision conflict requires refresh and a new preview. Network failure preserves the serialized exact request and exposes only an explicit identical retry. Editing selection, mapping, account, category, or revision invalidates preview/retry. No token persistence, local cache, accounting/domain changes, or external calls were added.

Validation run in `app/`:
- `npm test -- --reporter=dot`: 12 files, 101 tests passed (baseline was 12 files, 98 tests).
- `npm run check`: passed; svelte-check reported 0 errors and 0 warnings; API TypeScript check passed.
- `npm run build`: passed; Vite frontend and API TypeScript builds completed.
- UI integration-style tests exercise file selection and preview payload, explicit mapping/account/category, server issues blocking Apply, mapping invalidation, exact apply envelope, post-success ledger refresh, and frozen identical-request retry.

Gaps: no real-browser/manual run was performed. The added UI tests do not directly cover browser rejection of malformed UTF-8/oversized files, duplicate-source wording, or stale-revision wording; those server responses are handled in the UI, but dedicated UI assertions remain desirable. Mapping currently intentionally fixes the parser's supported date format to `YYYY-MM-DD`, positive-expense convention, and comma delimiter; date-format/sign/delimiter selection is outside this milestone.