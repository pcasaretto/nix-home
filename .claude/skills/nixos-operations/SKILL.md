---
name: nixos-operations
description: Safe, repository-specific evaluation, build, activation, and storage operations for NixOS hosts.
---

# NixOS operations in this repository

Use for NixOS configuration changes and host operations. The flake's active NixOS host is `cyberspace`; its modules are composed in `hosts/cyberspace/default.nix`. Keep operational changes scoped to the reviewed request. Never activate, mutate host state, or perform external actions without the operator's explicit approval.

## Establish the effective configuration

- Read the relevant host module and its imports; host behavior is composed from `hosts/cyberspace/*.nix`, shared modules, and flake inputs. Do not infer runtime behavior from one module in isolation.
- Evaluate the effective option from the flake output, not a file fragment. Examples:

  ```sh
  nix eval --json .#nixosConfigurations.cyberspace.config.fileSystems."/mnt/external" \
    --apply 'x: { inherit (x) device fsType options; }'
  nix eval --json .#nixosConfigurations.cyberspace.config.systemd.services.nas-storage-init.requires
  ```

- `nix eval` evaluates configuration; it does not build or activate it. Use the exact host attribute `.#nixosConfigurations.cyberspace`.

## Scope checks, evaluation, and builds

- Inspect repository tests before choosing checks. Host policy tests are under `tests/`; NOMAD's host-local operational tests are under `hosts/cyberspace/tests/`.
- Run only relevant non-activating checks. For example, changes to NFS storage policy: `bash tests/cyberspace-nas-storage-policy.sh`; NOMAD configuration/runtime contracts: `bash hosts/cyberspace/tests/nomad.sh`. Live NOMAD NAS scripts require the active host mount namespace/root and belong after an approved activation; do not run them as build checks.
- A scoped evaluation proves option values and module evaluation, not derivation buildability. A no-link build realizes the selected closure without changing the system profile or activating it:

  ```sh
  nix build --no-link --print-build-logs .#nixosConfigurations.cyberspace.config.system.build.toplevel
  ```

- Run the narrowest test/evaluation/build that exercises the change, once. Do not substitute `nix flake check` for a host-specific runtime check.

## Activation boundary

Activation changes the machine. Only activate after the operator explicitly approves the exact reviewed change set. Review the current worktree's complete diff and confirm the target host and intended files; build from that same worktree. Do not switch to a different revision, include unrelated dirty work, or use a stale review. If review scope is ambiguous, stop before activation.

After approval, the host command is:

```sh
sudo nixos-rebuild switch --flake /srv/nix-home#cyberspace
```

Do not run this command without explicit approval. A successful evaluation or build is not approval and is not evidence of successful activation.

## Service and network readback

After an approved operation, verify actual host state, not only Nix output. Use targeted readback:

```sh
systemctl status <unit> --no-pager
systemctl show <unit> -p ActiveState -p SubState -p ExecStart
journalctl -u <unit> -b --no-pager
findmnt -T <path> -o TARGET,SOURCE,FSTYPE,OPTIONS
ip -brief address
ip route
ss -lntup
```

Check the expected unit, mount source/type, listener address/port, interface, route, and firewall exposure against the effective configuration and intended service. A healthy process alone does not prove the correct storage or network path. Do not restart services, alter firewall/network state, or probe external endpoints without approval.

## NAS migration and rollback safety

For `/mnt/external` on `cyberspace`, the configured primary is a writable hard NFS mount from the exact UniFi Drive export declared in `hosts/cyberspace/external-drive.nix`. The retained USB rollback source is ext4 UUID `cc461254-dbd7-43fb-9d5d-06c4ccec15f7`, separately mounted read-only at `/mnt/external-rollback`. NOMAD bulk storage is on NAS; NOMAD databases/queue and selected service state stay on the internal SSD. Verify the current effective configuration before relying on these values.

Before any migration/cutover:

1. Inventory consumers and mutable data, including systemd services and application-managed child containers. Read the relevant host module and tests; do not assume stopping one parent stops its children.
2. Make a consistent, verified backup to independent storage. Stop each writer first where needed (especially databases); record source/destination, file counts or sizes, and checksums where practical; verify the backup can be read and restore a representative item or perform a documented restore check. A second path on the same NAS is not an independent backup.
3. Stop consumers before copying or switching storage. Confirm they are stopped and no writer remains. Preserve the old copy until the new path and application data are verified; do not automatically delete or sync a rollback copy.
4. Verify mount identity before allowing writes: `findmnt -T /mnt/external -o TARGET,SOURCE,FSTYPE,OPTIONS`, and confirm the exact expected NFS export and `nfs`/`nfs4` type. For USB rollback, verify the UUID with `blkid`/`findmnt` and keep it read-only. Never let a missing remote mount silently expose an empty local directory as the data store.
5. Verify service-account access using the actual account/group and a controlled read/write/rename/read-back check on the intended mounted path. Check UID/GID or server-side NFS mapping; root access does not prove service access. Remove only the test object you created.
6. Start consumers in dependency order and read back unit health, mount identity, application logs, and representative data. For NOMAD, use its scoped scripts in `hosts/cyberspace/tests/`; its NAS guard must not be replaced with an unsafe host-unmount test.

Rollback is a data operation, not just a config revert. Stop every consumer/writer first; reconcile or copy post-cutover writes and associated metadata to the rollback source, verify consistency, then restore the reviewed prior configuration and verify the local mount identity before restarting consumers. The retained USB copy can be stale; never blindly switch to it or mount it read-write as a shortcut. If backup, mount identity, or service-account access cannot be verified, stop before migration or rollback.