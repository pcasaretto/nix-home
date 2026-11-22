# Cyberspace Budget backup and restore

This tooling is an implementation and synthetic-data restore acceptance test only. It does not configure a schedule, encrypted off-host destination, NAS, retention, or production recovery. Never use a production database as a test fixture. The current app stores financial events, operation receipts and reconciliation evidence in `BUDGET_DB_PATH`; agent job/conversation events and commands are in the sibling `${BUDGET_DB_PATH}.agent-jobs.sqlite`. No persistent attachment directory is configured in the inspected application paths; the manifest records `attachments.status: none-configured`. Reassess this inventory if persistence is added.

Requirements and safety

- Run with Node 22 exposing `node:sqlite` and its `backup` function. This implementation uses SQLite's online backup API, not filesystem copying. The API produces a consistent snapshot of each individual database while SQLite may be using WAL.
- A financial DB and jobs DB are committed independently. There is no cross-database point-in-time transaction. The operator MUST stop/quiesce the entire application externally before backup and pass `--quiescent`. The flag is an attestation, not a lock or service check. Without genuine full application quiescence, job/ledger cross-database state can diverge.
- Store backups only in a private, access-controlled location. Files are mode 0600 and directories 0700. This is not encryption. Choose and validate an encrypted off-host destination before deployment; no NAS writes or destination setup are performed here.
- Each run creates a unique new directory. There is no overwrite, pruning, or retention cleanup. Protect and separately back up this history.
- Restore requires a pre-created empty isolated target directory. Never point it at the production data path. Validate destination and isolation yourself. Utility verifies checksums, identity/revision, schema table inventory, SQLite integrity, and supported manifest version before publishing files; it never changes the backup. A target that is empty is not automatically safe if it aliases a live path.
- The manifest names absent optional databases explicitly. Financial DB is required. Tokens/environment files are not read or copied.

Build and run

From this app directory, in the project's Nix tool environment (Node 22 and poppler-utils):

    npm run build:api
    node scripts/backup.mjs backup --db /private/path/budget.sqlite --destination /encrypted/off-host/location --quiescent
    mkdir -m 700 /private/isolated/restore-target
    node scripts/backup.mjs restore --backup /encrypted/off-host/location/budget-backup-... --target /private/isolated/restore-target

The restore target becomes populated with `financial.sqlite` and, if captured, `financial.sqlite.agent-jobs.sqlite`. Use the returned `dbPath` (`<target>/financial.sqlite`) as `BUDGET_DB_PATH`; the sibling filename then matches the server's `${BUDGET_DB_PATH}.agent-jobs.sqlite` lookup. Restore refuses symlink targets and publishes without replacing a concurrently created target file. Retain a copy of the manifest with the backup directory. Do not use `restore` as a way to replace or repair a populated database directory.

Human-approved production procedure (not executed)

1. Paulo/operator approves a maintenance window and identifies the real service and its configured database path and any attachment persistence path. Do not infer paths from this document.
2. Operator stops the complete application/worker through the approved service manager, confirms no process can write either database or attachments, then independently verifies the destination is encrypted, private, mounted/available, and has adequate capacity. This repository change does not authorize or execute service stop, sudo, mount, permissions changes, activation, or NAS access.
3. Operator invokes the command above with explicit quiescence attestation. Confirm the unique directory and manifest; copy/store only via the approved encrypted off-host procedure. No scheduling is enabled by this code.
4. For a restore drill, operator creates an isolated empty directory on a safe local scratch volume and invokes restore. Inspect restored DBs read-only and run application-level verification before considering recovery. Never restore over the live path.
5. Operator explicitly approves production recovery, stops writers, preserves the original data separately, validates the isolated restore and required attachments, then follows a separately reviewed service activation/recovery procedure. That activation and any production restore remain unexecuted.
6. Restart service only after the human-reviewed recovery procedure; verify health and ledger/job state. Started/paused job records remain state only; this utility does not launch or resume them.

Verification

`tests/backup-restore.test.ts` uses temporary SQLite stores and an actual authenticated HTTP server on the restored database path, with only the reporting provider simulated. It checks the projected ledger, persisted reporting-job question/result/state, idempotent operation retry, and the server's interrupted-started-job recovery policy. These tests do not establish off-host encryption, scheduled backups, production quiescence, attachment recovery, or operational recovery readiness.
