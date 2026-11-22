# Editable Budget release — November 19, 2026

Activated under Paulo's standing approval for verified budget-only releases on Cyberspace.

- Active closure: `/nix/store/acg7fz3aw6mkb5n5qg84wi6a0clirh9k-nixos-system-cyberspace-26.05.20261031.e3fb79c`
- Active package: `/nix/store/jqsqqpq3zy9hxsaly6qyl2f2kgzbj0y4-cyberspace-budget-0.1.0`
- Previous compatible closure: `/nix/store/2z5a7zi3ycx7km59qjzybl2x2jp5cp3j-nixos-system-cyberspace-26.05.20261031.e3fb79c`
- Frozen source and private evidence: `/var/lib/hermes/.local/state/budget-deployments/20261119-editable-budget/`

Tap a category to add funds or return available money to Ready to Assign without leaving Budget. The form previews Available, not monthly Assigned. Edits append signed allocation events through the existing endpoint; stale revisions require review, and an uncertain outcome can only be retried as the exact original operation. The editor retires an acknowledged request before refreshing.

The seven-file source delta is budget-only; the backend artifacts are byte-identical to the previous release. Local and Nix package suites passed 355 tests with 0 Svelte errors/warnings. An isolated browser/Caddy/SQLite run verified funding, return, cancellation, exact signed amounts and reload. Dry activation proposed only budget service replacement and Caddy reload.

After switch, system and profile matched the candidate, both units were active, the service had no automatic restarts, direct backend health and unauthorized-read rejection passed, and the proxied index, manifest, and worker matched the candidate package exactly. Fresh Chromium phone and desktop and Linux WebKit phone tests opened the editor, verified its decimal-comma preview, canceled, and checked focus returned to the row. All non-read HTTP requests were blocked; zero attempted writes or page errors. No live financial writes, database changes, backup, or private screenshots. Physical iPhone verification remains separate.
