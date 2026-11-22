# Private-network preview access

`services.cyberspace.budget.keylessPreview.enable` opts this preview into access without entering an access key. It defaults off. The API continues requiring its runtime bearer credential; Caddy sets the upstream Authorization header without exposing that credential to the browser or storing it in the generated configuration.

The enabled budget vhost permits actual peer IPs only: loopback, LAN `192.168.4.0/22`, LAN IPv6 `fdc2:44:d5fe:1::/64`, Tailscale IPv4 `100.64.0.0/10`, and Tailscale IPv6 `fd7a:115c:a1e0::/48`. Forwarded headers are not identity. Every device able to reach the vhost from these ranges can read and change the same budget; there is no per-user identity or authorization. This mode must not be used as public anonymous access. Do not add an upstream proxy whose local peer would hide untrusted callers without revisiting this trust boundary.

`GET /api/ui-bootstrap` returns only the non-secret access mode, with no-store headers. Network mode opens the app automatically. Token mode retains manual Access key / Unlock. The backend rejects foreign Origin or cross-site Fetch Metadata on mutations in network mode. This is not a replacement for future user authentication.

Disable the opt-in and deploy the scoped configuration to restore manual token mode. Never place API_TOKEN in client assets, URLs, localStorage, sessionStorage, or declarative Nix values. Caddy reads the existing runtime environment file in addition to its existing Cloudflare environment file; it must restart to pick up newly added environment-file settings.

## Repeatable synthetic acceptance

From the app directory, after `npm run build`, run with Nix Node 22, Chromium and the actual Caddy executable:

```
export CHROMIUM_PATH="$(command -v chromium)"
export CADDY_PATH=/path/to/caddy
node scripts/browser-private-access.mjs
```

The script extracts the budget vhost and matcher/proxy fragments from the actual Nix module, substitutes only the synthetic backend port and built web root, disables local automatic TLS/admin, and uses temporary SQLite databases and a randomly generated runtime-only token. It checks Caddy adaptation/validation, token absence from adapted JSON, actual-peer denial for API/static/bootstrap despite forged forwarding headers, direct backend authentication, caller Authorization replacement, cross-site mutation rejection, account creation and exact retry, browser account visibility after reload, empty first-run, and manual token mode. It cleans up local servers and databases and captures synthetic phone screenshots under `artifacts/private-access/`.

No live financial writes, real bank connectivity, physical iOS behavior, or production deployment is established by this local acceptance script. A separate scoped deployment and live read-only verification are required.

## Verified acceptance — November 13, 2026

The full local suite passed 269 tests across 48 files; Svelte/TypeScript checks and production/PWA build passed. The real Caddy/SQLite/Chromium script passed all network/authentication/CSRF checks and created an account through the keyless UI, verified its named 25.00 balance, and reloaded without a key. Phone screenshots were captured and the welcome screen was visually inspected. No live financial writes were performed.

A scoped system candidate was built successfully from the previous deployed frozen source plus only the budget package and its three affected host modules: `/nix/store/60sd068p4m3ma0rjqd8fnpakja0cmbxx-nixos-system-cyberspace-26.05.20261031.e3fb79c`. Its source is `/var/lib/hermes/.local/state/budget-deployments/20261113-keyless/source`. Dry activation showed Caddy and the budget service would restart. Paulo explicitly approved activation, which completed on November 13, 2026. Live HTTPS Chromium at 390×844 opened and reloaded without a key; API reads succeeded without a browser credential; cross-origin mutation attempts returned 403 without financial writes; the direct loopback backend still rejected unauthenticated reads with 401. Both services are active, the API remains loopback-only, Caddy retains both environment files, and no failed system units were reported. Only Caddy/budget unit definitions changed. Activation additionally started several previously inactive, already-configured services (including media, Paperless, Docker and Nomad); their unit definitions were unchanged. Live read-only verification and screenshot are in the deployment directory. Previous rollback closure: `/nix/store/56a1qdkwh41qfgc9a6w28yl76ffpnawg-nixos-system-cyberspace-26.05.20261031.e3fb79c`.

## Caddy implementation pitfalls

Keep the denial in the same mutually exclusive handle group as API/static/fallback handling, and test the actual adapted/runtime order; a standalone `respond` is sorted after handles and does not guard them. Set upstream Authorization once: combining deletion and setting of the same header can delete the injected value during request handling. The acceptance script caught this as an actual upstream 401 before removal of the redundant deletion.
