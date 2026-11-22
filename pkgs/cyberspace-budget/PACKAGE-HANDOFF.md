# Cyberspace Budget packaging handoff

Packaged as `cyberspace-budget` through `pkgs/default.nix`.

- Derivation: `/nix/store/pzlg3wa451riayzrb8ls07qrw2glcqg9-cyberspace-budget-0.1.0.drv`
- Output: `/nix/store/pzlg3wa451riayzrb8ls07qrw2glcqg9-cyberspace-budget-0.1.0`
- Dependency hash: `sha256-WXHs1j7jBv5Y6r+jUJRA0UrAa5jHDL5NEfPcdxmokIM=` from `nix run nixpkgs#prefetch-npm-deps -- pkgs/cyberspace-budget/app/package-lock.json`.

The package builds the production Vite/PWA shell and TypeScript API with Node 22's built-in SQLite, and runs the app checks and tests in the Nix build. Its source filter omits dependency installs, generated bundles, test artifacts/screenshots, docs, and `*-HANDOFF.md` files. Runtime contents are under `share/cyberspace-budget/web`, `lib/cyberspace-budget`, and `bin/cyberspace-budget-api`.

The API launcher requires explicit `API_TOKEN` and `BUDGET_DB_PATH`, defaults to loopback `127.0.0.1` and port 3000, and has no embedded token, provider credential, or store-local database path. Keep the database path in writable runtime state outside the Nix store.

Verification: `nix build .#cyberspace-budget --no-link --print-build-logs` succeeded; Nix ran `npm run check` and all 139 tests (20 files). Packaged-server smoke using a temporary SQLite DB and test-only token returned health `{"alive":true}`, unauthenticated API status 401, and authenticated empty unified projection with zero balances/events. The server was stopped and the temporary DB/WAL files removed. `git diff --check` passed. No deployment, activation, host service, or Caddy configuration was changed.

For flake source visibility, intent-to-add was limited to the package definition, package-local ignore file, package/lock/config entrypoints, and app `src/`, `tests/`, `scripts/`, and `public/` source trees. Generated `node_modules/`, `dist/`, `dist-web/`, and artifacts were not intent-to-added; `*-HANDOFF.md` and `docs/` remain untracked and are excluded from the build source.
