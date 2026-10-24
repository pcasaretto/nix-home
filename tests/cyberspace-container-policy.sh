#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$repo_root"

config=$(nix eval --json '.#nixosConfigurations.cyberspace.config' --apply '
  x: {
    dockerEnabled = x.virtualisation.docker.enable;
    containers = builtins.attrNames x.virtualisation.oci-containers.containers;
    piholeImage = x.virtualisation.oci-containers.containers.pihole.image;
    piholePorts = x.virtualisation.oci-containers.containers.pihole.ports;
    piholeOptions = x.virtualisation.oci-containers.containers.pihole.extraOptions;
    haMcpImage = x.virtualisation.oci-containers.containers."ha-mcp".image;
    haMcpOptions = x.virtualisation.oci-containers.containers."ha-mcp".extraOptions;
    planarallyRegistered = builtins.hasAttr "planarally" x.services.cyberspace.registeredServices;
    planarallyPort = builtins.hasAttr "planarally" x.services.cyberspace.ports.apps;
    openWebUIExec = x.systemd.services.open-webui.serviceConfig.ExecStart;
    sonarrPreStart = x.systemd.services.sonarr.preStart;
    radarrPreStart = x.systemd.services.radarr.preStart;
    prowlarrPreStart = x.systemd.services.prowlarr.preStart;
    jellyfinOpenFirewall = x.services.jellyfin.openFirewall;
    jellyfinLanPorts = x.networking.firewall.interfaces.wlan0.allowedTCPPorts;
    jellyfinWiredLanPorts = x.networking.firewall.interfaces.enu1u4.allowedTCPPorts;
    piholeBackupService = builtins.hasAttr "pihole-backup" x.systemd.services;
    piholeBackupTimer = builtins.hasAttr "pihole-backup" x.systemd.timers;
    containerHealthService = builtins.hasAttr "container-health-check" x.systemd.services;
    containerHealthScript = x.systemd.services.container-health-check.script or "";
    containerHealthTimer = builtins.hasAttr "container-health-check" x.systemd.timers;
    containerHealthOnActiveSec = x.systemd.timers.container-health-check.timerConfig.OnActiveSec or null;
    containerHealthHasOnBootSec = builtins.hasAttr "OnBootSec" x.systemd.timers.container-health-check.timerConfig;
  }
')

jq -e '
  .dockerEnabled == false and
  .containers == ["ha-mcp", "pihole"] and
  (.piholeImage | test("^docker\\.io/pihole/pihole@sha256:[0-9a-f]{64}$")) and
  (.haMcpImage | test("^ghcr\\.io/homeassistant-ai/ha-mcp@sha256:[0-9a-f]{64}$")) and
  (.piholePorts | index("127.0.0.1:8053:80/tcp") != null) and
  (.piholeOptions | index("--cap-add=NET_ADMIN") == null) and
  (.piholeOptions | index("--dns=127.0.0.1") == null) and
  (.piholeOptions | index("--memory=1g") != null) and
  (.piholeOptions | index("--pids-limit=512") != null) and
  (.haMcpOptions | index("--cap-drop=ALL") != null) and
  (.haMcpOptions | index("--security-opt=no-new-privileges") != null) and
  (.haMcpOptions | index("--memory=512m") != null) and
  (.haMcpOptions | index("--pids-limit=256") != null) and
  .planarallyRegistered == false and
  .planarallyPort == false and
  (.openWebUIExec | contains("--host 127.0.0.1")) and
  (.sonarrPreStart | contains("<BindAddress>127.0.0.1</BindAddress>")) and
  (.radarrPreStart | contains("<BindAddress>127.0.0.1</BindAddress>")) and
  (.prowlarrPreStart | contains("<BindAddress>127.0.0.1</BindAddress>")) and
  .jellyfinOpenFirewall == false and
  (.jellyfinLanPorts | index(8096) != null) and
  (.jellyfinWiredLanPorts | index(8096) != null) and
  .piholeBackupService and .piholeBackupTimer and
  .containerHealthService and .containerHealthTimer and
  .containerHealthOnActiveSec == "2m" and
  .containerHealthHasOnBootSec == false and
  (.containerHealthScript | contains("expected_code")) and
  (.containerHealthScript | contains("405"))
' <<<"$config" >/dev/null

printf 'Cyberspace container policy checks passed.\n'
