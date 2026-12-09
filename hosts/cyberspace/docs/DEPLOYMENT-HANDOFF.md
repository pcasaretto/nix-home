# Cyberspace Budget: original deployment handoff

Historical record. For current build, deploy, and rollback commands, use the [budget preview runbook](budget-preview-deployment.md#current-release-workflow).

Status: deployment configuration prepared; nothing activated. The service defaults to disabled and the dashboard/Caddy host are only configured when `services.cyberspace.budget.enable = true`. Do not enable until the credential file and authentication design have been explicitly reviewed.

## Files in this milestone

- `hosts/cyberspace/budget.nix` — disabled-by-default systemd service, dedicated unprivileged account, local private StateDirectory, loopback-only runtime API, and conditional dashboard registration.
- `hosts/cyberspace/ports.nix` — reserves `services.cyberspace.ports.apps.budget = 3187`.
- `hosts/cyberspace/caddy/services/budget.nix` — conditional HTTPS virtual host, package static files, API-only reverse proxy, SPA fallback, cache policy and security headers.
- `hosts/cyberspace/caddy/services/default.nix` — imports the Caddy module.
- `hosts/cyberspace/default.nix` — imports the host module without enabling it.
- `hosts/cyberspace/docs/DEPLOYMENT-HANDOFF.md` — this handoff.

Package files were already present in the dirty worktree and were not changed for this milestone. Parent-reported package build: `nix build .#cyberspace-budget` produced `/nix/store/pzlg3wa451riayzrb8ls07qrw2glcqg9-cyberspace-budget-0.1.0`.

## Runtime and activation prerequisites

1. Keep the option disabled until the operator has created an operator-managed, root-readable environment file outside the Nix store (for example `/run/secrets/cyberspace-budget.env`) containing `API_TOKEN=<operator-generated-long-random-value>`. No token is supplied here, and no secret was generated or read. `EnvironmentFile` must not be a literal secret in Nix.
2. Review/rework authentication before serving this app to any browser beyond tightly controlled LAN/Tailscale pilot access. The current browser presents the API's bearer-token login foundation; it is not production session authentication. TLS does not replace application authentication. Prefer a server-managed session design before wider deployment; do not mistake a shared bearer token for one.
3. The credential must be provisioned before enabling `services.cyberspace.budget.enable = true` and setting `environmentFile` to its absolute path. The module asserts that enabling without a path is invalid. Confirm the environment file is readable by the systemd manager and that its `API_TOKEN` value is nonempty.
4. Confirm DNS/resolution and the existing LAN/Tailscale HTTPS exposure policy for `budget.cyberspace.pcasaretto.com`. Caddy's existing interface-scoped 80/443 rules are unchanged. The API port 3187 is loopback-only and no firewall rule is added.
5. Then, only with operator approval, evaluate and activate the complete intended host change set. Activation was withheld in this milestone.

## Data, recovery and limitations

SQLite lives at `/var/lib/cyberspace-budget/budget.sqlite` in the service's private local `StateDirectory`; it is not placed on NAS/NFS. Application writes are intended to remain append-only. No backup job/destination is configured: confirm a suitable consistent SQLite backup and restore plan separately before using real financial data. Do not claim the host's general backups cover this state without verifying it.

The API currently has bearer login foundation rather than production session auth. Optional conversational provider reporting is unconfigured and makes no provider request without operator-supplied settings/credentials. One offline pending state remains in the browser workflow; inspect app handoffs and test it before real use. Physical iPhone/Safari installation and lifecycle are untested. Browser automation is not physical-device validation. The app's own domain contract documents further prototype semantics that are not production-complete; read `pkgs/cyberspace-budget/app/docs/domain-contract.md` and the app handoffs before pilot.

## Checks

Required package check: `nix build .#cyberspace-budget --no-link --print-build-logs` (parent-reported successful store output above).

Verified in this worktree:

- Disabled host evaluation: `enable=false`, no `cyberspace-budget` systemd unit, no dashboard entry, no budget vhost; reserved API port is 3187.
- Enabled evaluation with only the dummy string `/run/secrets/dummy-budget.env`: dedicated `cyberspace-budget` user, `StateDirectory=cyberspace-budget`, port 3187, conditional dashboard/vhost present, and package launcher resolved. The dummy path was never created or read.
- Enabled candidate host `system.build.toplevel` built successfully using that dummy path; disabled candidate host also built successfully. Builds do not activate.
- `nix flake check --no-build` passed.
- Generated enabled Caddyfile includes the TLS host, `/api/*` reverse proxy exclusively to `127.0.0.1:3187`, non-API static/deep-link handling, and cache/security headers. Caddyfile adaptation succeeded. Full `caddy validate` reached config adaptation but stopped when Caddy tried to open an existing unrelated `/var/log/caddy/access-paperless.cyberspace.pcasaretto.com.log` and received permission denied; no log permissions were changed.
- `git diff --check` passed.

## Runtime compatibility review

- Confirmed incompatibility: running the packaged Node 22.23.4 runtime under Linux `PR_SET_MDWE` with `PR_MDWE_REFUSE_EXEC_GAIN` aborts in V8 while allocating/recommitting executable pages. The constants were taken from the installed Linux UAPI header (`linux/prctl.h`); the helper only set this process restriction and exec'd Node. This reproduces the `MemoryDenyWriteExecute=true` behavior without system activation.
- The packaged Node 22.23.4 API was launched through the MDWE helper with `NODE_OPTIONS=--jitless`. It printed its listening line but exited before readiness: `ReferenceError: WebAssembly is not defined` from Node's bundled `undici` HTTP parser initialization (`lazyllhttp`). Jitless disables WebAssembly needed by the server's request stack; the earlier MDWE-only V8 executable-page failure is likewise incompatible with this runtime. Therefore both `MemoryDenyWriteExecute` and the `--jitless` workaround have been removed for Node rather than disabling runtime features blindly. This is a compatibility exception for the required Node runtime; other sandbox restrictions remain.
- Verified the actual packaged API without MDWE and without jitless, using a disposable SQLite file and explicit test-only token: health returned 200, unauthenticated events returned 401, authenticated read returned an empty stream, valid opening assignment append returned 201, and after graceful stop/restart the authenticated read contained the same sole event at revision 1. Both process stops exited 0. The runtime emitted only Node's experimental SQLite warning and the listening line.
- `PrivateUsers=true` is retained; namespace access to the systemd-created writable state directory was not exercised in this unprivileged test. Treat it as an activation-verification prerequisite, not a proven property; verify the service can create/open its StateDirectory under the actual unit sandbox before considering deployment complete.
- API binds explicitly to `127.0.0.1`; Caddy's CSP `connect-src 'self'` permits same-origin worker fetches. No conflict was found by source inspection; browser behavior was not re-run.
- No system activation, actual systemd unit start, sudo, real credentials, or real data were used. The runtime test exercised the packaged process directly without systemd sandboxing, so it does not prove the complete unit sandbox or PrivateUsers/StateDirectory interaction.

The parent-reported package build output is `/nix/store/pzlg3wa451riayzrb8ls07qrw2glcqg9-cyberspace-budget-0.1.0`. A dummy path is an evaluation value only; it is not a created credential file. Nix emitted pre-existing deprecation/flake trust warnings; no relevant evaluation/build failure remained beyond the Caddy log-file validation blocker noted above.
