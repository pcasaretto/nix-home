---
name: nix-cleanup
description: Scoped Nix configuration checks and safe cleanup guidance
---

# Nix checks and cleanup

Use the current `flake.nix` outputs and repository paths as the source of
truth. The configured hosts are `nixosConfigurations.cyberspace` and
`darwinConfigurations.littlelover`; standalone Home Manager is
`homeConfigurations."pcasaretto@littlelover"`. Preserve Darwin support. Do
not refer to obsolete hosts or assume a CI workflow exists: this repository
has no `.github/workflows/ci.yml`.

## Evaluation, build, activation

From the repository root, evaluate the NixOS system derivation without
building:

```bash
nix eval --raw .#nixosConfigurations.cyberspace.config.system.build.toplevel.drvPath
```

To prove the system derivation builds without creating a `result` symlink:

```bash
nix build --no-link .#nixosConfigurations.cyberspace.config.system.build.toplevel
```

`nix flake check --no-build` is an evaluation/check pass with derivation
builds skipped. It is not a build proof, and evaluating a derivation path is
not a build. None of these commands activates the system.

Activation requires explicit human approval after reviewing the worktree and
proposed changes. Keep it separate from verification; only an approved
operator may run `sudo nixos-rebuild switch --flake .#cyberspace`. For Darwin,
the current target is `sudo darwin-rebuild switch --flake .#littlelover`.

## Scoped checks and formatting

Choose checks that exercise the edited surface. For NixOS configuration
assertions and generated policy/script checks, inspect the relevant script in
`hosts/cyberspace/tests/`; for example, `bash
hosts/cyberspace/tests/nomad.sh` runs its selected evaluations and syntax
checks without activation. Review integration scripts before running them:
some may need a live host or create/remove test resources.

The flake formatter is Alejandra, configured as `nix fmt`. Format only
changed Nix paths, e.g. `nix fmt -- hosts/cyberspace/default.nix`. Do not use
whole-tree formatting or auto-fix commands for a scoped change. Do not claim
Statix, Deadnix, or CI checks are required or guaranteed unless a current
repository workflow explicitly establishes that.

## Cleanup principles

- Remove unused bindings and obsolete references only when they are within
  the requested scope.
- Prefer the narrowest validation that covers a change; broader flake checks
  do not replace a build when buildability is the question.
- Never activate a host as a verification step.
