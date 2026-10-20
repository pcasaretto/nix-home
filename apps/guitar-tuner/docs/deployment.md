# Deployment and rollback

## Intended endpoint

`https://tuner.cyberspace.pcasaretto.com`

The hostname resolved to `100.80.157.34` from Cyberspace during implementation. This confirms local resolver behavior, not resolution from every LAN client. Existing Caddy network policy permits HTTPS on Tailscale and wlan0. This change does not open new ports or create a public Tailscale Funnel. TLS is not user authentication: access control remains the homelab network boundary.

## Files

- `pkgs/guitar-tuner/default.nix`: reproducible npm build, typecheck and unit tests, static output only.
- `pkgs/default.nix`: package export.
- `hosts/cyberspace/caddy/services/guitar-tuner.nix`: TLS vhost, security/cache headers and dashboard registration.
- `hosts/cyberspace/caddy/services/default.nix`: one new import; preserve unrelated pending edits.

The SPA has no path routes. Missing scripts return 404 rather than index HTML. Hashed assets are cacheable; HTML revalidates. Styles permit inline style attributes for reactive visualization; scripts and worker modules remain same-origin with no unsafe-eval requirement.

## Verify before activation

Run from `/srv/nix-home`:

```sh
bash tests/guitar-tuner-policy.sh
nix build --no-link --print-out-paths .#guitar-tuner
# Pass the returned output path to:
bash tests/guitar-tuner-package.sh /nix/store/<actual-output>-guitar-tuner-0.1.0
nix eval --raw '.#nixosConfigurations.cyberspace.config.system.build.toplevel.drvPath'
nix build --no-link '.#nixosConfigurations.cyberspace.config.system.build.toplevel'
nix flake check --no-build
git diff --check
```

Git-backed flakes need to see newly added files. Stage only the tuner files (or use intent-to-add during development), never `git add -A` on the dirty homelab worktree. No dependency hash may be invented; regenerate `npmDepsHash` with `prefetch-npm-deps apps/guitar-tuner/package-lock.json` if dependencies change.

## Activation is a human approval step

Do not autonomously run `nixos-rebuild switch`. The repository had unrelated pending host changes before implementation, so a rebuild of this worktree can include more than this tuner. Review `git diff` and `git diff --cached`, isolate the desired configuration or approve its whole scope, then have the human operator activate the candidate using the normal workflow.

After activation:

1. Fetch the exact HTTPS URL; confirm trusted certificate, successful response and intended security/cache headers.
2. Check from both the intended LAN client and Tailscale client; verify the hostname resolves/reaches the host there.
3. Fetch an emitted worker and worklet and verify JavaScript Content-Type. A made-up `/assets/missing.js` must be 404, not HTML with a 200 status.
4. Open the dashboard and its Overtone link.
5. On a real phone, allow the microphone, tune all six strings against a trusted reference tuner, test alternate tuning/manual target, stop, resume, and deny permission.
6. Test GPU on real supported hardware and CPU-only fallback. Record browser, device, backend, precision and response time; software-rendered/headless results do not prove physical GPU performance.
7. Inspect network requests while tuning: there must be no outgoing audio traffic.

## Rollback

Use the existing human-approved NixOS generation rollback process, or restore the prior package/module configuration and build/activate that candidate. Do not reset unrelated repository changes. No database or persistent audio migration is involved.
