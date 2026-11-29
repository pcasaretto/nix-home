#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

config="$(nix eval --impure --json --expr '
let
  flake = builtins.getFlake (toString ./.);
  c = flake.nixosConfigurations.cyberspace.config;
  nasConsumers = [
    "podman-sublarr" "jellyfin" "jellyfin-admin-init"
    "radarr" "radarr-setup" "radarr-telegram-setup" "radarr-prowlarr-sync"
    "sonarr" "sonarr-setup" "sonarr-telegram-setup" "sonarr-prowlarr-sync"
    "transmission" "prometheus-transmission-exporter"
    "prometheus-exportarr-radarr-exporter" "prometheus-exportarr-sonarr-exporter"
    "pihole-backup" "nix-home-backup"
  ];
  paperlessConsumers = [
    "paperless-web" "paperless-consumer" "paperless-scheduler"
    "paperless-task-queue" "paperless-admin-init"
  ];
in {
  mountDevice = c.fileSystems."/mnt/external".device;
  mountType = c.fileSystems."/mnt/external".fsType;
  mountOptions = c.fileSystems."/mnt/external".options;
  paperlessDataDir = c.services.paperless.dataDir;
  paperlessMediaDir = c.services.paperless.mediaDir;
  paperlessConsumptionDir = c.services.paperless.consumptionDir;
  piholeVolumes = c.virtualisation.oci-containers.containers.pihole.volumes;
  rollbackDevice = c.fileSystems."/mnt/external-rollback".device;
  rollbackType = c.fileSystems."/mnt/external-rollback".fsType;
  rollbackOptions = c.fileSystems."/mnt/external-rollback".options;
  nixHomeBackupExists = builtins.hasAttr "nix-home-backup" c.systemd.services;
  nixHomeBackupUser = c.systemd.services.nix-home-backup.serviceConfig.User;
  nixHomeBackupCalendar = c.systemd.timers.nix-home-backup.timerConfig.OnCalendar;
  nixHomeBackupPersistent = c.systemd.timers.nix-home-backup.timerConfig.Persistent;
  storageReadyExists = builtins.hasAttr "nas-storage-ready" c.systemd.services;
  storageInitExists = builtins.hasAttr "nas-storage-init" c.systemd.services;
  paperlessStateExists = builtins.hasAttr "paperless-state-ready" c.systemd.services;
  paperlessStateUser = c.systemd.services."paperless-state-ready".serviceConfig.User;
  paperlessPrivateUsersDisabled = builtins.all
    (name: !(c.systemd.services.${name}.serviceConfig.PrivateUsers or false))
    paperlessConsumers;
  transmissionPrivateUsersDisabled = !(c.systemd.services.transmission.serviceConfig.PrivateUsers or false);
  nasConsumersRequireStorage = builtins.all
    (name: builtins.elem "nas-storage-init.service" (c.systemd.services.${name}.requires or []))
    nasConsumers;
  paperlessConsumersRequireState = builtins.all
    (name: builtins.elem "paperless-state-ready.service" (c.systemd.services.${name}.requires or []))
    paperlessConsumers;
  paperlessStateRequiresStorage = builtins.elem
    "nas-storage-init.service"
    (c.systemd.services."paperless-state-ready".requires or []);
  usbWatchdogGone = !(builtins.hasAttr "external-drive-watchdog" c.systemd.services);
  usbRestartPathGone = !(builtins.hasAttr "external-drive-services-restart" c.systemd.services);
  usbRestartPathUnitGone = !(builtins.hasAttr "external-drive-services-restart" c.systemd.paths);
}
')"

printf '%s\n' "$config" | jq -e '
  .mountType == "nfs" and
  .mountDevice == "192.168.4.30:/volume/79703010-a862-4efe-91e6-ae5deda4e519/.srv/.unifi-drive/Shared_Drive/.data" and
  (.mountOptions | index("rw") != null) and
  (.mountOptions | index("hard") != null) and
  .paperlessDataDir == "/var/lib/paperless" and
  .paperlessMediaDir == "/mnt/external/paperless/media" and
  .paperlessConsumptionDir == "/var/lib/paperless/consume" and
  (.piholeVolumes | index("/var/lib/pihole/pihole:/etc/pihole") != null) and
  (.piholeVolumes | index("/var/lib/pihole/dnsmasq.d:/etc/dnsmasq.d") != null) and
  .rollbackDevice == "/dev/disk/by-uuid/cc461254-dbd7-43fb-9d5d-06c4ccec15f7" and
  .rollbackType == "ext4" and (.rollbackOptions | index("ro") != null) and
  .paperlessStateExists and .paperlessStateUser == "paperless" and
  .paperlessPrivateUsersDisabled and
  .transmissionPrivateUsersDisabled and
  .paperlessStateRequiresStorage and
  .storageReadyExists and .storageInitExists and
  .nixHomeBackupExists and
  .nixHomeBackupUser == "pcasaretto" and
  .nixHomeBackupCalendar == "*-*-* 03:30:00" and
  .nixHomeBackupPersistent and
  .nasConsumersRequireStorage and .paperlessConsumersRequireState and
  .usbWatchdogGone and .usbRestartPathGone and .usbRestartPathUnitGone
' >/dev/null
printf 'NAS storage policy checks passed\n'
