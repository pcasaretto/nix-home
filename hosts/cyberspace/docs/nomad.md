# Project NOMAD on Cyberspace

`../nomad.nix` owns NOMAD's systemd lifecycle, Docker runtime, private Caddy
routes, storage paths, and secret generation. Existing OCI services remain on
Podman. The Debian installer is not used.

## Access

- Command Center: https://nomad.cyberspace.pcasaretto.com
- Information Library: https://kiwix.cyberspace.pcasaretto.com
- Without internet/DNS/TLS: `http://<Cyberspace LAN IP>:8092` (read-only library).
- Management requires Tailscale or a local SSH tunnel, not just LAN access.
  `http://<Cyberspace Tailscale IP>:8089` is the DNS/TLS-independent dashboard.
- Backend ports 8088 and 8090 are localhost-only. Read-only library access is
  restricted to private/Tailscale source addresses. Do not use Funnel.

NOMAD has Docker socket access and is therefore root-equivalent. Treat everyone
with access to its management UI as a host administrator. The offline HTTP routes
are deliberately unencrypted and intended only for a trusted local network.

## Storage and offline readiness

Bulk content lives on the NAS at `/mnt/external/nomad/storage`, mounted as
`/app/storage` in NOMAD. `NOMAD_STORAGE_PATH` uses that same host path, so newly
created library containers use the NAS too. ZIMs, maps, uploaded source documents,
and their small content manifests live there; capacity checks report NAS space.

The following state stays on the internal SSD under `/var/lib/project-nomad`:

- `mysql/`, `redis/`: database and queue persistence
- `storage/qdrant`, `storage/qdrant-snapshots`: search index and snapshots
- `storage/logs`: overlaid into the admin container as local logs
- `images/`, `admin.env`, `mysql.env`: recovery image and private generated secrets

Native Ollama and its model directory are unchanged. The NAS is assumed to be
available; this is internet-independent storage, not NAS-independent storage.
Docker and the application require the verified NFS export, and re-check its
exact source/type before startup so missing NAS storage cannot silently become
an empty local directory. The daemon-level dependency also covers NOMAD-managed
child containers with automatic restart policies. Revisit that dependency before
adding unrelated Docker workloads; existing Podman workloads are unaffected.

The former local bulk files in `storage/zim`, `storage/maps`, etc. are retained
for at least a seven-day soak period and are not automatically deleted or kept
in sync. They are a pre-cutover rollback copy, not an active second library.
Before rollback, stop NOMAD and Kiwix, reconcile any post-cutover NAS writes and
associated metadata, then restore the prior local-storage configuration. Never
blindly switch to the stale local copy. Future UI-installed apps default to NAS
storage; review database/filesystem requirements before enabling additional apps.

The initial content is a small English survival and medical-reference starter
collection, not a complete Wikipedia mirror. Maps, courses and AI models must be
downloaded separately. Content added through the UI is persistent application
state, not part of the Nix store. Do not confuse installing NOMAD with downloading
all its advertised content.

Back up both `/mnt/external/nomad/storage` and `/var/lib/project-nomad`
(including cached Docker images) to independent storage. A NAS alone is not a
backup. For a consistent database backup, stop `project-nomad.service` before
copying its database directory. Child apps managed by NOMAD have their own Docker
restart policies and are not stopped by this unit; stop relevant child apps too
before copying their mutable state. Keep the directory and secrets private.

## ARM build and updates

Upstream currently publishes an amd64-only management image. This configuration
pins the upstream source revision and builds the same Dockerfile natively for
ARM64 (`TARGETARCH=arm64`). The previously verified ARM64 application image
is reused as a base for a new security image; a `--no-cache` overlay upgrades
Debian packages and fails unless `libbrotli1` includes Bookworm's fix for
CVE-2026-111497 and Node is the patched `22.23.4`. The new image tag prevents
silently reusing the vulnerable base. A saved archive of the **base** image
may be loaded for recovery, but is never used as the patched final image.
After building the security image, keep it cached for offline starts. A clean
source build on a new machine still needs network access (including libzim).

There is no upstream self-updater or disk-collector sidecar in this deployment.
Update the pinned revision/hash intentionally, rebuild, verify ARM compatibility,
and keep the previous image for rollback. Source pinning is not a fully hermetic
image build: the upstream Dockerfile fetches Debian/npm dependencies, and its base
image and UI-managed app image tags can move. MySQL and Redis are pinned to ARM64
manifest digests. Preserve working images for
recovery rather than assuming a future rebuild without internet will work.

Docker defaults new published ports to localhost. Newly installed apps need
explicit private Caddy routes to be accessed remotely. The Kiwix route is already
provided. Set Kiwix's persistent launch override through
`PUT /api/system/services/custom-url` with
`{"service_name":"nomad_kiwix_server","custom_url":"https://kiwix.cyberspace.pcasaretto.com"}`;
keep its catalog `ui_location` port unchanged. Some optional upstream app images
may not support ARM64.

## Shared native Ollama

NOMAD uses the existing NixOS Ollama service, not a second model server. Set
`POST /api/ollama/configure-remote` to
`{"remoteUrl":"http://host.docker.internal:11434"}`. This persistent UI configuration
reuses existing chat models. Qdrant is provided by the Nix-managed Compose stack.

The private Compose `ollama-host` sidecar forwards TCP to a read-only mounted
Unix socket. The socket-activated NixOS proxy connects only to native Ollama's
localhost port. Nothing is published on the LAN, Ollama's binding stays
`127.0.0.1`, and its Vulkan configuration and model directory are unchanged.
Open WebUI continues using that same service. An embedding model may still be
needed for document ingestion; it is separate from existing chat models.

The proxy uses Docker's private `host.docker.internal` alias because Ollama's
localhost DNS-rebinding protection rejects arbitrary Host headers. No broad
OLLAMA_ORIGINS allowance is needed.

Qdrant's official ARM64 container aborts on Asahi's 16 KiB memory pages because
of its bundled jemalloc. The stack instead loads a Nix-built OCI image using
nixpkgs Qdrant and its page-size-compatible allocator. Qdrant is private to the
NOMAD network, has no host ports, and keeps its data in `storage/qdrant` and
snapshots in `storage/qdrant-snapshots`. Its image tag is derived from the image
build rather than just the package version, so packaging changes are deployed.
The startup script adopts only an incompatible `nomad_qdrant` container while
preserving that bind mount, then updates exactly its catalog row with the custom
image and disables in-app auto-updates. Upgrade this component through Nix, not
NOMAD's service installer. The Nix image omits Qdrant's optional web dashboard;
its REST/gRPC APIs remain available internally.

## Verification

From the repository root:

```sh
bash hosts/cyberspace/tests/nomad.sh
nix flake check --no-build
nix build --no-link .#nixosConfigurations.cyberspace.config.system.build.toplevel
```

After activation, run the NAS guard and live storage acceptance tests in the
host mount namespace, then exercise real library content and shared Ollama:

```sh
sudo nsenter -t 1 -m -- bash /srv/nix-home/hosts/cyberspace/tests/nomad-nas-guard.sh
sudo nsenter -t 1 -m -- bash /srv/nix-home/hosts/cyberspace/tests/nomad-nas.sh
sudo nsenter -t 1 -m -- bash /srv/nix-home/hosts/cyberspace/tests/nomad-offline.sh
sudo nsenter -t 1 -m -- bash /srv/nix-home/hosts/cyberspace/tests/nomad-ollama.sh
```

The guard's negative test uses an isolated mount namespace, never disrupting the
host NAS. It does not simulate every network outage or replace a reboot test.
Also verify `project-nomad.service`, Docker container health,
`/api/health`, both offline HTTP ports, and an actual article in the library.
A successful system build or health endpoint alone does not prove that content
has been downloaded or can be read offline.
