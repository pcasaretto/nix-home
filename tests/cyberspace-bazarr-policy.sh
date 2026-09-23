#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
nix eval --json .#nixosConfigurations.cyberspace.config --apply 'c: {
  enable = c.services.bazarr.enable;
  firewall = c.services.bazarr.openFirewall;
  port = c.services.bazarr.listenPort;
  group = c.services.bazarr.group;
  preStart = c.systemd.services.bazarr.preStart or "";
  credentials = c.systemd.services.bazarr.serviceConfig.LoadCredential or [];
  secretRestart = c.sops.secrets.sonarr-api-key.restartUnits ++ c.sops.secrets.radarr-api-key.restartUnits;
  condition = c.systemd.services.bazarr.unitConfig.ConditionPathExists or "";
  restart = c.systemd.services.external-drive-services-restart.script;
  proxy = c.services.caddy.virtualHosts."bazarr.${c.services.cyberspace.domain}".extraConfig or "";
  registered = c.services.cyberspace.registeredServices.bazarr.enabled or false;
}' | jq -e '
  .enable and (.firewall == false) and (.port == 6767) and
  (.group == "media") and (.preStart | contains("127.0.0.1")) and
  (.condition | startswith("/dev/disk/by-uuid/")) and
  (.restart | contains("bazarr.service")) and
  (.credentials | any(startswith("sonarr-api-key:"))) and
  (.credentials | any(startswith("radarr-api-key:"))) and
  (.secretRestart | index("bazarr.service") != null) and
  (.preStart | contains("CREDENTIALS_DIRECTORY")) and
  (.proxy | contains("127.0.0.1:6767")) and .registered
'
