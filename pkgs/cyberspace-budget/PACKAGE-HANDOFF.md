# Cyberspace Budget packaging

The application is an independently locked flake in this directory. Build it from the repository root with:

```sh
nix build ./pkgs/cyberspace-budget
```

`flake.lock` pins the app's `nixpkgs` input to the `release-26.05` revision `e3fb79ca95ef3745893aef57674336cd77f2c76f`, retaining the recorded `lastModified` and `narHash` from the former root lock. The root flake does not import this app flake or its package dependencies.

The default flake package builds the production Vite/PWA shell and TypeScript API with Node 22 and runs `npm run check` and `npm test` before installation. Runtime contents are under `share/cyberspace-budget/web`, `lib/cyberspace-budget`, and `bin/cyberspace-budget-api`. For deployment and rollback, see the [host runbook](../../hosts/cyberspace/docs/budget-preview-deployment.md).

The API launcher requires explicit `API_TOKEN` and `BUDGET_DB_PATH`, defaults to loopback `127.0.0.1` and port 3000, and has no embedded token, provider credential, or store-local database path. Keep the database path in writable runtime state outside the Nix store.

The package retains Unix platform metadata; its standalone flake exposes x86_64 and aarch64 Linux and Darwin systems.
