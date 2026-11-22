# Account API foundation (slice 1)

Authenticated routes reuse the existing bearer token, Origin validation, JSON content-type requirement, and bounded request body handling.

`GET /api/accounts` returns `{ revision, accounts: [{ id, name, type, closed, balance }] }`. `revision` is the global event cursor; balances are joined from `projectUnified`, not calculated in a second ledger. Card balances use owed-positive / issuer-credit-negative signed liability; checking, savings, and cash balances are nonnegative assets.

`POST /api/accounts` strict request fields:

- Create: `{ operationId, expectedRevision, id, name, type, openingDate, openingBalance }` (`type`: checking, savings, cash, card).
- Legacy registration: same identity/revision fields plus `action: "register"`; requires `name` and `type`, omits opening fields. This emits no monetary movement.
- Rename: `{ operationId, expectedRevision, id, action: "rename", name }`.
- Close: `{ operationId, expectedRevision, id, action: "close" }`; only zero current balance is accepted.

Every operation appends exactly one `unified` event and a durable operation receipt atomically. `account-created` contains immutable initial name/type/opening date/balance, so creation and opening cannot split across transactions. Opening is an asset and is excluded from income. `account-registered`, `account-renamed`, and `account-closed` carry no monetary amount. Types are immutable. Legacy IDs with existing unified history must be explicitly registered, never opened again. Nonzero card opening balances are explicitly unsupported in this slice; legacy card histories remain unchanged.

Next slice may rely on `UnifiedEvent` variants `account-created`, `account-registered`, `account-renamed`, `account-closed` in `src/unified-ledger.ts`; all include stable `account` ID and standard event `id`, `effectiveDate`, `recordedAt`. Registration resolves legacy IDs without rewriting their transactions. Before enabling account-specific entry paths, add registry-aware type/reference checks to the append boundary: this foundation currently preserves the legacy unified-event route for compatibility, so this slice does not yet claim strict type enforcement for all money writes. Bank register UI, transfer workflows, statement reconciliation, CSV import, and account-specific closure obligations are subsequent work.
