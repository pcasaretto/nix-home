# Card refund and credit integration

Reporting treats each card refund as a separate negative expense movement on its effective date. The original purchase remains gross (or uses its explicit correction amount); refunds retain their own event ID and link to the original purchase, account, and resolved category. Period totals and drilldowns include the same dated movements. Openings, transfers, payments, and reserve movements are excluded from spending/income.

Budget averages use net signed spending by effective month, including refunds in their own month. The proposal exposes `netNegativeMonthPolicy`: negative net months remain negative observations in the average; the resulting allocation target is floored at zero because negative assignments are not offered. This concerns spending averages only, not assignments/funding.

Reconciliation accepts legacy `statementLiabilityMinor` as a positive amount owed; the route converts it to the reconciliation engine's signed balance (`-statementLiabilityMinor`). For explicit signed input, use `statementBalanceMinor`: negative means owed and positive means issuer credit in the reconciliation engine's convention. This is distinct from unified projection `liabilities`, where owed is positive and credit is negative. Approval stores immutable, snapshot-bound evidence and does not create monetary entries or claim bank verification. Mismatches and stale/forged previews are rejected without writes. Unsupported correction/void history remains explicitly rejected.

Card credit is a separate budget asset from bank cash. It must never be labeled as bank cash or income. Manual refund entry references an existing card purchase and records a positive amount with an effective date and source event ID.

Verification: source-level integration tests cover dated report rows, signed-average movements, and signed-credit reconciliation. The real HTTP paid-credit flow, append-only evidence/retry rejection cases, full test/check/build, and Nix package build have passed. Real-model and physical iOS behavior remain untested.
