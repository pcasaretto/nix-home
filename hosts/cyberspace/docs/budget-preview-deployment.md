# Cyberspace Budget private preview deployment

## Current release workflow

NixOS owns the service account, secrets, database directory, routing, and release command. It does not build, test, install, or select a budget version. The API and web root use the same GC-rooted profile, `/nix/var/nix/profiles/cyberspace-budget-preview`. An OS switch preserves its selection; on a new host with no release, systemd skips the API until the first app deploy.

**One-time host setup:** `budget-preview-release` comes from the active NixOS configuration, not the app build. On `cyberspace`, check `test -x /run/current-system/sw/bin/budget-preview-release`. If it is missing, check the selected release as described below, review the host changes, and have the operator activate them with `sudo nixos-rebuild switch --flake /srv/nix-home#cyberspace`. This installs the command, its authorization policy, and the unit that uses the release profile. Subsequent app deploys do not need `sudo` or a host switch.

If the dispatcher reports `/run/wrappers/bin/pkexec: No such file or directory`, the command is installed but its privilege wrapper is not. On NixOS 26.11 the module enables `security.polkit.enablePkexecWrapper` when a release operator is configured. Activate the corrected host configuration before retrying; the ordinary `pkexec` binary in the Nix store is not a substitute.

To verify delegated releases without activating the host, run the VM test from the repository root. It uses the host's pinned nixpkgs, disables sudo, and exercises both the release operator and an unauthorized account:

```sh
nix build --no-link --impure --expr 'import ./hosts/cyberspace/tests/budget-release.nix { pkgs = (builtins.getFlake (toString ./.)).nixosConfigurations.cyberspace.pkgs; }'
```

The application has its own flake and dependency lock under `pkgs/cyberspace-budget`. From the repository root on `cyberspace`, as the configured release operator:

```sh
release=$(nix build --no-link --print-out-paths ./pkgs/cyberspace-budget) &&
  budget-preview-release deploy "$release"
```

This is the release gate: a failed build or app test leaves the existing release alone. A successful deploy selects the package, restarts only the API, and checks its health. To select the preceding retained generation, run `budget-preview-release rollback`. This rolls back code, not SQLite data; check schema compatibility before rolling back. Host and app rollbacks are independent. Do not delete profile generations needed for recovery.

For the first host cutover, check `readlink -e /nix/var/nix/profiles/cyberspace-budget-preview` before switching. If a release is selected, that is the version the new unit will serve, even if the old unit points elsewhere. If no profile exists, deploy an explicitly chosen release once the new unit is installed. No application build or test is required just to upgrade NixOS.

Check the boundary after changing host integration with `bash tests/cyberspace-budget-isolation.sh`. It inspects the host derivation's transitive build dependencies without running budget tests or activating the host.

## Historical deployment records

The following records describe earlier whole-host deployments, not the current procedure.

### Original live configuration

- Origin: `https://budget.cyberspace.pcasaretto.com`
- Service: `cyberspace-budget.service`, dedicated `cyberspace-budget` user.
- Backend: `127.0.0.1:3187` only, through existing Caddy HTTPS and private-network routing.
- Runtime state: `/var/lib/cyberspace-budget/budget.sqlite` and its `.agent-jobs.sqlite` sibling, private directory 0700 and files 0600.
- Credential: `/var/lib/cyberspace-budget-secrets/api.env`, root-owned private directory 0700 and file 0600. No credential value is recorded here or in the Nix store.
- Declarative enablement: `hosts/cyberspace/budget-deployment.nix`, imported by the host entrypoint.
- Activated closure: `/nix/store/jqk2i07izw40i53wlrd5gdl4kn8sq2rk-nixos-system-cyberspace-26.05.20261031.e3fb79c`.
- Previous closure: `/nix/store/rvg6jkvaqp71nfy5g6fyj1kqhahpbx0d-nixos-system-cyberspace-26.05.20261031.e3fb79c`.

## Scope isolation

Built from a frozen snapshot of Git HEAD plus only the budget package and its host imports, port, Caddy module, and explicit enablement. Unrelated working-tree Hermes, Nomad, and Hyprland changes were excluded. No commits were made. The snapshot manifest is in the task scratch directory; this directory is not a durable source-of-truth substitute for the repository.

The gateway sandbox initially made `/run/nixos` read-only. Dry activation and the approved activation were executed in PID 1's mount namespace. Dry activation showed Caddy/DBus reloads and a Polkit restart; the latter unit definitions compared identically to live. Activation started the new budget unit successfully. The existing root Hermes control-directory write permissions were restored to non-group/other-writable after the upstream activation reset them; unrelated declarative Hermes changes were not deployed.

## Read-back verification

- systemd budget and Caddy services active; budget main process running as its dedicated service user.
- Backend bound only to loopback.
- Backend `/health`: 200.
- HTTPS app origin: 200 with trusted TLS.
- Unauthorized `/api/accounts`: 401; authorized read: 200.
- Empty preview database: zero accounts, revision zero; no synthetic test finances were inserted into the live instance.
- Missing asset: 404; SPA deep link: 200; CSP allows same-origin worker.
- Real Nix Chromium at phone viewport authenticated against HTTPS and opened the Accounts screen, with no page errors.

## UX refresh — November 12, 2026

Paulo explicitly approved replacing the preview after reviewing the new first-run screenshot. Activated `/nix/store/56a1qdkwh41qfgc9a6w28yl76ffpnawg-nixos-system-cyberspace-26.05.20261031.e3fb79c`; rollback closure is the original closure above. Source snapshot is `/var/lib/hermes/.local/state/budget-deployments/20261112-ux/source`, outside the auto-pruned scratch directory. It includes only the budget package and the same scoped host integration, excluding unrelated worktree changes. Packaged API JavaScript compared byte-identical to the previous package. Package checks passed all 263 tests. Dry activation showed only budget restart and Caddy reload.

Activated and read back both services as active, the new backend ExecStart, loopback health, HTTPS, unauthorized accounts rejection, and authenticated Accounts access. Real Chromium at 390×844 unlocked the deployed site and showed the bank-first Add bank account action; no horizontal overflow or page errors. No live financial writes or synthetic data were introduced. The preview currently has zero accounts. Live screenshot and read-only verification script are beside the source snapshot; no credential values are stored in them. Unlock now opens unified budgeting automatically; users no longer need to select a ledger mode. Existing clients may need to close/reopen the app to load the new shell.

## Astra interface deployment — November 15, 2026

Activated `/nix/store/bpg34gs5142ar140x5a8mf9kgx7hkprm-nixos-system-cyberspace-26.05.20261031.e3fb79c` under Paulo's standing budget-scoped deployment authorization. Rollback: `/nix/store/3ci6g5fpcbgccv50nya88w4a192zqq5f-nixos-system-cyberspace-26.05.20261031.e3fb79c`. Durable source and verification records: `/var/lib/hermes/.local/state/budget-deployments/20261115-interface/`. The snapshot was copied from the previous deployed host configuration with only the budget package overlaid; unrelated dirty host changes were excluded. Dry activation showed only budget restart and Caddy reload. Packaged API output compared byte-identical to the previous deployment.

Shipped the grouped Budget worksheet, focused assignment/category management, ordinary Activity list and named transaction entry, and focused Accounts/detail actions. Confirmed 296 tests in 53 files in both the development run and Nix package build, zero type-check warnings/errors, frontend/API/PWA build success, and a real temporary SQLite/Caddy/Chromium journey covering account creation, category/group setup, allocation, spending, reload persistence, account-prefilled entry, and access-boundary checks. Reports navigation works; ordinary period-based reporting design remains incomplete and external reporting providers remain unconfigured.

Live read-back verified the exact activated closure, both services active, no failed units, loopback-only API listener, fresh keyless Chromium loading the new fingerprinted bundle, enabled focused account creation, Activity entry point, authenticated account reads, no overflow/page errors, backend unauthenticated 401 and cross-site invalid write rejection 403. No live financial records were created or edited.

Upgrade caveat: the retained live-browser check observed a waiting worker but immediately reopening a window kept the previous shell, so that check failed and was not reported as success. A separate old-to-new **packaged** Chromium upgrade fixture passed when all app windows were closed and a 1.5-second gap allowed worker activation before reopening; no caches were deleted. Physical iOS/Safari lifecycle and pending offline-intent upgrade preservation are not established by this fixture. Do not clear site data to force an upgrade.

## Original preview limitations

The app currently requires entering a bearer key per browser session, then selecting Unified ledger / Accounts. The key was provided separately as a private attachment, not as a URL token. Optional providers remain unconfigured; no external financial-model processing was enabled. Encrypted off-host backup scheduling, full production security review, physical iPhone acceptance, and remaining bank-import UI work are not claimed complete.
