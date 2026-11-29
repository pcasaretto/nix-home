# Nix home

This repository is a Nix flake for NixOS, nix-darwin, and Home Manager.

## Flake entry points

- `nixosConfigurations.cyberspace` — the NixOS host, assembled from
  `hosts/common/core`, `hosts/common/linux`, and `hosts/cyberspace`.
- `darwinConfigurations.littlelover` — the nix-darwin host.
- `homeConfigurations."pcasaretto@littlelover"` — standalone Home Manager.
- `hosts/common/` contains shared core, Linux, and Darwin modules.
- `home-manager/modules/` contains common, Darwin, and profile modules;
  `home-manager/users/` contains user configurations.
- `modules/nixos/`, `overlays/`, and `pkgs/` contain reusable NixOS modules,
  overlays, and packages. The `omp` package is exposed only for
  `aarch64-linux`.

Use the current flake outputs as the source of truth for host names and paths;
do not assume old hosts such as `heatseeker` or `overdose` still exist.
Preserve Darwin support when changing shared configuration.

## Worktree identity and commits

On this workstation, `/srv/nix-home` is the user's checkout. Tool-created
copies under `/tmp` are disposable; never edit, verify, or commit there unless
the user explicitly requests it.

Before changing files or running checks, resolve the root with `pwd` and
`git rev-parse --show-toplevel` from `/srv/nix-home`. Use that explicit path
for file operations and `commit.draft({ repo: "/srv/nix-home" })`. Review
`git status --short` in that checkout first and preserve unrelated changes.
Run verification and check status there again. If `/srv/nix-home` is
unavailable or points to a different repository, stop before making changes
and report the mismatch.

## Safe NixOS evaluation and build

Run commands from the repository root. The following target the current
`cyberspace` host and do not activate it:

```bash
# Evaluate the system derivation path; this does not build it.
nix eval --raw .#nixosConfigurations.cyberspace.config.system.build.toplevel.drvPath

# Build the system closure without creating a ./result symlink.
nix build --no-link .#nixosConfigurations.cyberspace.config.system.build.toplevel
```

Evaluation is not build proof. `nix flake check --no-build` evaluates flake
checks without building their derivations; it does not prove the system
derivation builds. Neither evaluation nor a build activates the host.

Activation is a separate, human-approved operation. Only after reviewing the
worktree and the proposed system changes, the operator may choose to run:

```bash
sudo nixos-rebuild switch --flake .#cyberspace
```

Never activate a host as part of routine verification or without that review
and approval. Darwin activation is likewise separate:
`sudo darwin-rebuild switch --flake .#littlelover`.

## Scoped checks and formatting

Use the narrowest check for the changed configuration. The NixOS host has
assertion/policy checks under `hosts/cyberspace/tests/`; for example, from the
repository root:

```bash
bash hosts/cyberspace/tests/nomad.sh
```

That script evaluates selected configuration values and checks generated
script syntax; it does not build or activate the host. Other test scripts may
perform live integration work or create/remove test resources: inspect their
contents and prerequisites before running them. `nix flake check --no-build`
is a broader flake check, not a substitute for a build.

The flake formatter is Alejandra (`nix fmt`). Format only the Nix files you
changed, for example:

```bash
nix fmt -- hosts/cyberspace/default.nix
```

Do not run auto-fixers or formatters over the whole tree for a scoped change.
Do not claim CI guarantees unless a current workflow defines them; this
repository has no `.github/workflows/ci.yml`.

## OMP

Run OMP from the repository root so it discovers this repository's
`.claude/skills/` and related project guidance. Do not rely on discovery from a
subdirectory.
