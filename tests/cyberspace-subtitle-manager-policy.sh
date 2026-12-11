#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

nix eval --json path:.#nixosConfigurations.cyberspace.config --apply 'c: let
  worker = c.systemd.services.subtitle-manager;
  sonarr = c.systemd.services.subtitle-manager-sonarr-setup;
  radarr = c.systemd.services.subtitle-manager-radarr-setup;
in {
  enabled = worker.enable;
  exec = worker.serviceConfig.ExecStart;
  environment = worker.environment;
  loadCredential = worker.serviceConfig.LoadCredential;
  user = worker.serviceConfig.User;
  group = worker.serviceConfig.Group;
  supplementaryGroups = worker.serviceConfig.SupplementaryGroups;
  readWritePaths = worker.serviceConfig.ReadWritePaths;
  protectSystem = worker.serviceConfig.ProtectSystem;
  stateMode = worker.serviceConfig.StateDirectoryMode;
  runtimeMode = worker.serviceConfig.RuntimeDirectoryMode;
  requiresMount = builtins.elem "mnt-external.mount" worker.requires;
  requiresNasInit = builtins.elem "nas-storage-init.service" worker.requires;
  cliInstalled = builtins.any (p: (p.pname or "") == "subtitle-manager") c.environment.systemPackages;
  secretMode = c.sops.secrets.subtitle-manager-accounts.mode;
  secretOwner = c.sops.secrets.subtitle-manager-accounts.owner;
  socketDir = worker.serviceConfig.RuntimeDirectory == "subtitle-manager";
  mediaSupplement = builtins.elem "media" worker.serviceConfig.SupplementaryGroups;
  controlGroup = c.users.groups.subtitle-control != {};
  sonarrSocketGroup = builtins.elem "subtitle-control" c.systemd.services.sonarr.serviceConfig.SupplementaryGroups;
  radarrSocketGroup = builtins.elem "subtitle-control" c.systemd.services.radarr.serviceConfig.SupplementaryGroups;
  arrSocketGidMapped = builtins.all (kind: c.systemd.services.${kind}.serviceConfig.PrivateUsers == "identity") ["sonarr" "radarr"];
  operatorSocketGroup = builtins.elem "subtitle-control" c.users.users.pcasaretto.extraGroups;
  sonarrExec = sonarr.serviceConfig.ExecStart;
  radarrExec = radarr.serviceConfig.ExecStart;
  sonarrRequires = sonarr.requires;
  radarrRequires = radarr.requires;
  sonarrCredentials = sonarr.serviceConfig.LoadCredential;
  radarrCredentials = radarr.serviceConfig.LoadCredential;
  obsoleteContainer = builtins.hasAttr "sublarr" c.virtualisation.oci-containers.containers;
  oldPort = builtins.hasAttr "sublarr" c.services.cyberspace.ports.media;
  caddyImport = builtins.hasAttr "sublarr" c.services.cyberspace.registeredServices;
}' | jq -e '
  .enabled and
  (.exec | endswith("/bin/subs-worker")) and
  .environment.TMPDIR == "/run/subtitle-manager" and
  .environment.SUBS_SOCKET == "/run/subtitle-manager/control.sock" and
  .environment.SUBS_DB == "/var/lib/subtitle-manager/jobs.sqlite3" and
  .environment.SUBS_TV_ROOT == "/mnt/external/media/tv" and
  .environment.SUBS_MOVIE_ROOT == "/mnt/external/media/movies" and
  (.loadCredential | any(startswith("sonarr-api-key:"))) and
  (.loadCredential | any(startswith("radarr-api-key:"))) and
  (.loadCredential | any(startswith("accounts:"))) and
  .user == "subtitle-manager" and .group == "subtitle-control" and
  (.supplementaryGroups | index("media") != null) and
  (.readWritePaths | index("/run/subtitle-manager") != null) and
  (.readWritePaths | index("/var/lib/subtitle-manager") != null) and
  (.readWritePaths | index("/mnt/external/media/tv") != null) and
  (.readWritePaths | index("/mnt/external/media/movies") != null) and
  .protectSystem == "strict" and .stateMode == "0700" and .runtimeMode == "0750" and
  .requiresMount and .requiresNasInit and .cliInstalled and
  .secretMode == "0400" and .secretOwner == "root" and
  (.sonarrExec | endswith("/bin/subs-arr-hook") and contains("/bin/subs-arr-setup sonarr ")) and
  (.radarrExec | endswith("/bin/subs-arr-hook") and contains("/bin/subs-arr-setup radarr ")) and
  (.sonarrRequires | index("subtitle-manager.service") != null) and
  (.sonarrRequires | index("sonarr.service") != null) and
  (.radarrRequires | index("subtitle-manager.service") != null) and
  (.radarrRequires | index("radarr.service") != null) and
  (.sonarrCredentials | any(startswith("sonarr-api-key:"))) and
  (.radarrCredentials | any(startswith("radarr-api-key:"))) and
  (.obsoleteContainer | not) and (.oldPort | not) and (.caddyImport | not) and
  .socketDir and .mediaSupplement and .controlGroup and .sonarrSocketGroup and
  .radarrSocketGroup and .arrSocketGidMapped and .operatorSocketGroup
' >/dev/null
printf 'Subtitle Manager host policy checks passed\n'
