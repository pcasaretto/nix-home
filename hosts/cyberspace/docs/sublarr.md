# Sublarr

Sublarr is the host's subtitle search/download/upgrade service. It runs as an
OCI container (`podman-sublarr.service`) with host networking so it can reach
the loopback-only Sonarr, Radarr and Jellyfin APIs. Caddy is the only external
route:

- URL: `https://sublarr.cyberspace.pcasaretto.com`
- Passwordless: no HTTP basic auth. The Caddy vhost only accepts clients from
  the tailnet (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`), the local LAN
  (`192.168.4.0/22`) and localhost; everything else gets `403`.
- Sublarr's own UI auth is intentionally unconfigured. Any device on those
  networks can administer Sublarr. Use Tailscale ACLs to restrict devices, or
  re-add Caddy `basic_auth` if that is too broad.

## Current safety posture

- Bazarr is removed from the configuration. Sublarr runs with
  `SUBLARR_SCHEDULER_ROLE=primary`, so it is the sole background subtitle
  writer.
- Media is mounted read-write. Monitor the first scheduled wanted/upgrade
  passes in the Activity and Wanted views.
- The rootless trial container has been removed; port 5765 is used by the Nix
  container.

## State and migration

- State: `/var/lib/sublarr` (SQLite DB, encryption key, logs, backups).
- `sublarr-bootstrap.service` copies the trial configuration from
  `/home/pcasaretto/.local/share/sublarr/config` once, if `/var/lib/sublarr`
  does not already have a database. A fresh install starts empty and is
  configured through the UI.
- `sublarr-setup.service` reconciles the loopback Sonarr and Radarr connections
  from sops on every boot. If the database is replaced, or one connection is
  removed while testing, the next boot restores it. It also seeds the media
  path mapping and selects `qwen3:latest` when no Ollama model is configured.
  Other UI state (providers, profiles, media servers) is not overwritten.
- Back up `sublarr.db` together with `.encryption_key`; the key decrypts stored
  provider credentials.

## Language configuration

Sublarr's provider layer accepts `pt`, not `pb` or BCP-47 `pt-BR`.
The seeded profile is named `Portuguese (Brazil)` and targets `pt`; provider
results may be Brazilian or European Portuguese. Re-scan wanted items after
changing a profile's target language.

Translation uses the `openai_compat` backend pointed at the Fireworks
connection from Open WebUI (`https://api.fireworks.ai/inference/v1`,
`accounts/fireworks/models/deepseek-v4p1-flash-1017`). The provider key is
stored in Sublarr's DB; if it is rotated in Open WebUI, update the Sublarr
backend config too. Ollama keeps the local `qwen3:latest` model for health
checks and non-translation AI features, not for translation.

Provider coverage in the current state:

- OpenSubtitles.com/org credentials imported during migration.
- `provider_budget_enabled` is off because the key pool has no OpenSubtitles
  row; add a pool row before re-enabling it.
- LegendasNet is not a Sublarr provider; its credentials were not
  imported.

## Operations

```bash
systemctl status podman-sublarr.service sublarr-bootstrap.service
journalctl -u podman-sublarr.service -n 100
curl http://127.0.0.1:5765/api/v1/health
```

`podman-sublarr.service` requires `mnt-external.mount` and
`nas-storage-init.service`, so a missing NAS blocks startup instead of letting
Sublarr scan an empty tree.
