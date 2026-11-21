# Project NOMAD: MySQL 8.4 LTS migration

The Compose declaration uses a locally rebuilt image based on pinned MySQL
8.4.13 and a **new** `mysql84/` bind mount. The local security layer replaces
the upstream Go 1.24.6 `gosu` entrypoint binary with `gosu` 1.20 built using
Go 1.26.10, and replaces MySQL Shell's bundled certifi 2026.2.25 with
2026.10.19. Its source, Go dependencies, and Python wheel are hash-pinned in
`nomad.nix`; the service builds the image before Compose starts it. Do not
reuse `mysql/` with 8.4: upgrades can change the data files and
make rollback to 8.0 impossible. The one-shot NOMAD unit refuses to start
unless `mysql84/auto.cnf` and `mysql84-ready.sha256` exist.

## Cutover (bounded NOMAD downtime)

1. Build and check the full NixOS generation *before* stopping the application.
   Test the pinned 8.4 image in an isolated container using the existing
   `mysql.env`; restore a non-production NOMAD dump and connect with the
   application image's `mysql2` driver and `admin.env` credentials.
2. Stop only `nomad_admin` to freeze application writes, leaving `nomad_mysql`
   running. Take a **fresh** consistent `mysqldump --single-transaction` of
   the `nomad` schema to a root-only, gzip-tested file in `backups/`. Also
   preserve the 8.0 `mysql/` directory and the prior all-databases backup.
3. Restore the fresh dump into the separately initialized 8.4 instance.
   Verify the schema/table count, service catalog count, and authentication as
   `nomad_user`; create the root-only ready marker with the dump's SHA-256.
   Stop the isolated 8.4 instance before Compose starts from its data files.
4. Activate the prebuilt NixOS generation. Confirm `nomad_mysql` is healthy,
   uses the pinned image and `mysql84/` bind, `nomad_admin` is healthy, the
   catalog is intact, and the NOMAD HTTP endpoint responds. Verify the exact
   effective image and data mount, not merely the tag in the Nix file.
5. Keep `mysql/` and both dumps until the 8.4 deployment has been exercised.
   An in-place downgrade is **not** a rollback. To revert, stop NOMAD, select
   the prior NixOS generation and old `mysql/` bind, then switch. Data written
   only after the 8.4 cutover would require a separate export/reconciliation.

Never put passwords or SQL dumps in Git or the Nix store. The temporary
compatibility container and network are disposable; the persistent `mysql84/`
directory is not.
