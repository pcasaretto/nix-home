# Bank pilot acceptance and recovery

Status: PASS — focused test (1/1), full suite (45 files, 257 tests), check, and production build passed with Node 22 and Poppler. Nix package build and physical-device/model quality are separate gates.

Scope: authenticated HTTP against disposable SQLite databases; no production data or host paths. Amounts below are integer minor units. Fixture dates are 2026-06-01 through 2026-06-06.

Expected economic sequence

- Open Checking at 100000 and Savings at 50000. These openings are assets, not income.
- Create Food metadata and allocate 10000.
- Append a 15000 Checking→Savings transfer (zero income/expense), a funded 3000 card purchase, and a 3000 card payment from Checking.
- Import payroll +20000 and groceries -5000 from signed bank CSV. Explicitly match the existing transfer and card payment by exact account/date/signed amount; do not create duplicate movement rows.
- Expected: Checking 97000; Savings 65000; combined bank cash 162000; income 20000; spending 8000 (groceries 5000 plus the card purchase 3000); card liability and payment reserve 0. Opening balances never count as income. Assert nonnegative Ready to Assign and cash conservation across envelopes/reserves/RTA.

Workflow and recovery checks

- Assert source-row ordinals remain the CSV parser's actual ordinals and preview carries source hash, mapping, signed amounts, and raw row evidence.
- Exact same operation retry returns its original receipt, including after restart/restore; a different operation for the already-imported same source/mapping conflicts without postings.
- Stale preview and unknown category reject without event, revision, or receipt changes.
- Review a statement with the opening anchor, imported payroll/spend, transfer and source-card-payment. Statement balance is 97000; an unreviewed pending withdrawal of 2000 dated on/before the cutoff belongs in working 95000 but not the reviewed statement balance. Approve only zero-difference exact preview, append immutable evidence, and change no financial projection. Wrong closing, missing anchor, unknown IDs, and stale preview must reject without writes.
- Stop every application/test writer before calling createBackup(..., { quiescent: true }). Backup financial SQLite and optional sibling `${dbPath}.agent-jobs.sqlite`; restore only into a pre-created empty isolated directory. Since `createApiServer` constructs `AgentJobStore`, expect the jobs sibling to exist even with no queued jobs. Start authenticated API against restored `financial.sqlite` (jobs sibling path `${restoredDbPath}.agent-jobs.sqlite`). Verify account names/types, balances, source hash/raw provenance, import and approval receipts/evidence, database ID/global revision stability, and duplicate-safe exact retry.
- Reconciliation evidence is labeled `snapshot-bound`; without cutoff-history revalidation, do not claim it remains currently valid after later economic events.

Run focused test with Node 22 and Poppler. This result records the executed focused test, full suite, typecheck, and build gates only; no claim here establishes Nix package build, physical iOS behavior, or real-model quality.
