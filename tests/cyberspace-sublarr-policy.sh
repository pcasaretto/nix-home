#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

nix eval --json .#nixosConfigurations.cyberspace.config --apply 'c: {
  port = c.services.cyberspace.ports.media.sublarr;
  image = c.virtualisation.oci-containers.containers.sublarr.image;
  extraOptions = c.virtualisation.oci-containers.containers.sublarr.extraOptions or [];
  cmd = c.virtualisation.oci-containers.containers.sublarr.cmd or [];
  volumes = c.virtualisation.oci-containers.containers.sublarr.volumes or [];
  env = c.virtualisation.oci-containers.containers.sublarr.environment or {};
  autoStart = c.virtualisation.oci-containers.containers.sublarr.autoStart or false;
  tmpfiles = c.systemd.tmpfiles.rules or [];
  bootstrap = c.systemd.services.sublarr-bootstrap.script or "";
  requires = c.systemd.services.podman-sublarr.requires or [];
  after = c.systemd.services.podman-sublarr.after or [];
  proxy = c.services.caddy.virtualHosts."sublarr.${c.services.cyberspace.domain}".extraConfig or "";
  registered = c.services.cyberspace.registeredServices.sublarr;
  domain = c.services.cyberspace.domain;
  setup = c.systemd.services.sublarr-setup.script or "";
  setupCreds = c.systemd.services.sublarr-setup.serviceConfig.LoadCredential or [];
  setupEnv = c.systemd.services.sublarr-setup.environment or {};
  setupRequires = c.systemd.services.sublarr-setup.requires or [];
}' | jq -e '
  (.port == 5765) and
  (.image | startswith("ghcr.io/abrechen2/sublarr@sha256:")) and
  (.extraOptions | index("--network=host") != null) and
  (.cmd | join(" ") | contains("127.0.0.1:5765")) and
  (.volumes | index("/var/lib/sublarr:/config:rw") != null) and
  (.volumes | index("/mnt/external/media:/media:rw") != null) and
  (.env.PUID == "1000") and (.env.PGID == "1002") and
  (.env.SUBLARR_MEDIA_PATH == "/media") and
  (.env.SUBLARR_CONFIG_DIR == "/config") and
  (.env.SUBLARR_SCHEDULER_ROLE == "disabled") and
  (.env.SUBLARR_STATS_ENDPOINT == "") and
  .autoStart and
  (.tmpfiles | any(test("/var/lib/sublarr"))) and
  (.bootstrap | contains("/home/pcasaretto/.local/share/sublarr/config")) and
  (.bootstrap | contains("sublarr.db")) and
  (.requires | index("mnt-external.mount") != null) and
  (.requires | index("nas-storage-init.service") != null) and
  (.requires | index("sublarr-bootstrap.service") != null) and
  (.after | index("sublarr-bootstrap.service") != null) and
  (.proxy | contains("@private remote_ip 127.0.0.1/32 ::1/128 100.64.0.0/10 fd7a:115c:a1e0::/48 192.168.4.0/22")) and
  (.proxy | contains("handle @private")) and
  (.proxy | contains("reverse_proxy http://127.0.0.1:5765")) and
  (.proxy | contains("respond 403")) and
  (.proxy | contains("basic_auth") | not) and
  (.setup | contains("sublarr-setup.py")) and
  (.setupCreds | any(startswith("sonarr-api-key:"))) and
  (.setupCreds | any(startswith("radarr-api-key:"))) and
  (.setupEnv.SUBLARR_URL == "http://127.0.0.1:5765") and
  (.setupRequires | index("podman-sublarr.service") != null) and
  (.registered.enabled == true) and
  (.registered.url == "https://sublarr.\(.domain)") and
  (.registered.port == 5765)
' >/dev/null
printf 'Sublarr policy checks passed\n'
