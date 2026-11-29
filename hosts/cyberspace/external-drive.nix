{
  config,
  pkgs,
  lib,
  ...
}: let
  driveUuid = "cc461254-dbd7-43fb-9d5d-06c4ccec15f7";
  mountpoint = "/mnt/external";
  nixHomeBackupDirectory = "${mountpoint}/backup/nix-home/snapshots";
  nasSource = "192.168.4.30:/volume/79703010-a862-4efe-91e6-ae5deda4e519/.srv/.unifi-drive/Shared_Drive/.data";

  nasMountCheck = pkgs.writeShellScript "nas-storage-ready" ''
    set -euo pipefail
    ${pkgs.util-linux}/bin/findmnt -rn -M "${mountpoint}" -S "${nasSource}" -t nfs >/dev/null
  '';

  nasDirectoryInit = pkgs.writeShellScript "nas-storage-init" ''
    set -euo pipefail
    umask 0002
    ${pkgs.coreutils}/bin/mkdir -p \
      "${mountpoint}/backups/cyberspace/pihole" \
      "${nixHomeBackupDirectory}" \
      "${mountpoint}/downloads/.incomplete" \
      "${mountpoint}/downloads/sonarr" \
      "${mountpoint}/downloads/radarr" \
      "${mountpoint}/downloads/lidarr" \
      "${mountpoint}/media/music" \
      "${mountpoint}/media/photos" \
      "${mountpoint}/media/tv" \
      "${mountpoint}/media/movies" \
      "${mountpoint}/paperless/media"
  '';

  paperlessStateCheck = pkgs.writeShellScript "paperless-state-ready" ''
    set -euo pipefail
    database=/var/lib/paperless/db.sqlite3
    if [ ! -s "$database" ]; then
      echo "Paperless local database is missing; refusing to initialize an empty database"
      exit 1
    fi
    result=$(${pkgs.sqlite}/bin/sqlite3 "$database" 'PRAGMA quick_check;')
    if [ "$result" != ok ]; then
      echo "Paperless local database failed SQLite quick_check: $result"
      exit 1
    fi
  '';
  nixHomeBackupScript = pkgs.writeShellScript "nix-home-backup" ''
    set -euo pipefail

    if ! ${pkgs.util-linux}/bin/findmnt -rn -M "${mountpoint}" -S "${nasSource}" -t nfs >/dev/null; then
      echo "Refusing Nix configuration backup: expected NAS mount is not active" >&2
      exit 1
    fi

    ${pkgs.coreutils}/bin/install -d -m 0750 "${nixHomeBackupDirectory}"
    timestamp=$(${pkgs.coreutils}/bin/date -u +%Y%m%dT%H%M%SZ)
    snapshot="${nixHomeBackupDirectory}/$timestamp"
    temporary="${nixHomeBackupDirectory}/.incomplete-$timestamp-$$"
    if [ -e "$snapshot" ]; then
      echo "Refusing to overwrite existing snapshot: $snapshot" >&2
      exit 1
    fi

    cleanup() {
      ${pkgs.coreutils}/bin/rm -rf -- "$temporary"
    }
    trap cleanup EXIT

    ${pkgs.coreutils}/bin/mkdir "$temporary"
    ${pkgs.rsync}/bin/rsync --archive --no-owner --no-group -- /srv/nix-home/ "$temporary/"
    ${pkgs.coreutils}/bin/mv -- "$temporary" "$snapshot"
    trap - EXIT

    # Keep daily snapshots for 30 days; prune only after a new snapshot is published.
    ${pkgs.findutils}/bin/find "${nixHomeBackupDirectory}" \
      -mindepth 1 -maxdepth 1 -type d -name '????????T??????Z' -mtime +30 \
      -exec ${pkgs.coreutils}/bin/rm -rf -- {} +
  '';

  nasConsumers = [
    "podman-sublarr"
    "jellyfin"
    "jellyfin-admin-init"
    "radarr"
    "radarr-setup"
    "radarr-telegram-setup"
    "radarr-prowlarr-sync"
    "sonarr"
    "sonarr-setup"
    "sonarr-telegram-setup"
    "sonarr-prowlarr-sync"
    "transmission"
    "prometheus-transmission-exporter"
    "prometheus-exportarr-radarr-exporter"
    "prometheus-exportarr-sonarr-exporter"
    "pihole-backup"
    "nix-home-backup"
  ];
  paperlessConsumers = [
    "paperless-web"
    "paperless-consumer"
    "paperless-scheduler"
    "paperless-task-queue"
    "paperless-admin-init"
  ];
in {
  # Keep existing media paths, but mount the verified NAS export at that path.
  # NFS is intentionally a hard mount for writable application data; an outage
  # after mount can block filesystem I/O, so the source USB remains preserved.
  fileSystems."${mountpoint}" = {
    device = nasSource;
    fsType = "nfs";
    options = [
      "rw"
      "vers=3"
      "_netdev"
      "nofail"
      "noauto"
      "x-systemd.automount"
      "x-systemd.mount-timeout=15s"
      "hard"
    ];
  };

  # Keep the USB source available only on an explicit, read-only rollback mount.
  # It must be normally unmounted before the NAS takes over /mnt/external.
  fileSystems."/mnt/external-rollback" = {
    device = "/dev/disk/by-uuid/${driveUuid}";
    fsType = "ext4";
    options = [
      "ro"
      "nofail"
      "noauto"
      "x-systemd.device-timeout=5s"
      "errors=remount-ro"
      "noatime"
    ];
  };

  # Preserve the group for existing local service configuration. UniFi Drive's
  # collaborative NFS export maps client identities through its squash policy.
  users.groups.external = {
    gid = 1001;
  };

  systemd.services =
    (lib.genAttrs nasConsumers (name:
      {
        requires = ["nas-storage-init.service"];
        after = ["nas-storage-init.service"];
      }
      // lib.optionalAttrs (name == "transmission") {
        # NFS all-squash ownership is not visible inside PrivateUsers.
        serviceConfig.PrivateUsers = lib.mkForce false;
      }))
    // (lib.genAttrs paperlessConsumers (_: {
      requires = ["paperless-state-ready.service"];
      after = ["paperless-state-ready.service"];
      serviceConfig.PrivateUsers = lib.mkForce false;
    }))
    // {
      nas-storage-ready = {
        description = "Verify the expected UniFi Drive NFS export is mounted";
        requires = ["mnt-external.mount"];
        after = ["mnt-external.mount"];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = nasMountCheck;
        };
      };

      nas-storage-init = {
        description = "Initialize required directories on the verified NAS export";
        requires = ["nas-storage-ready.service"];
        after = ["nas-storage-ready.service"];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = nasDirectoryInit;
        };
      };

      paperless-state-ready = {
        description = "Require the migrated local Paperless database before startup";
        requires = ["nas-storage-init.service"];
        after = ["nas-storage-init.service"];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          User = config.services.paperless.user;
          ExecStart = paperlessStateCheck;
        };
      };

      nix-home-backup = {
        description = "Back up the Nix configuration to the NAS";
        requires = ["nas-storage-init.service"];
        after = ["nas-storage-init.service"];
        serviceConfig = {
          Type = "oneshot";
          User = "pcasaretto";
          ExecStart = nixHomeBackupScript;
        };
      };
    };
  systemd.timers.nix-home-backup = {
    description = "Daily Nix configuration backup to the NAS";
    wantedBy = ["timers.target"];
    timerConfig = {
      OnCalendar = "*-*-* 03:30:00";
      Persistent = true;
      RandomizedDelaySec = "15m";
    };
  };

  # Disable autosuspend for the retained SanDisk rollback source.
  services.udev.extraRules = ''
    ACTION=="add", SUBSYSTEM=="usb", ATTR{idVendor}=="0781", ATTR{power/autosuspend}="-1"
  '';
}
