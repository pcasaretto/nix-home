{
  pkgs,
  lib,
  ...
}: let
  driveUuid = "cc461254-dbd7-43fb-9d5d-06c4ccec15f7";
  mountpoint = "/mnt/external";
  mountUnit = "mnt-external.mount";
  deviceUnit = "dev-disk-by\\x2duuid-cc461254\\x2ddbd7\\x2d43fb\\x2d9d5d\\x2d06c4ccec15f7.device";
  expectedMountCheck = "${pkgs.util-linux}/bin/findmnt -rn -M \"${mountpoint}\" -S \"UUID=${driveUuid}\" -t ext4";

  mediaServices = [
    "bazarr"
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
    "paperless-web"
    "paperless-consumer"
    "paperless-scheduler"
    "paperless-task-queue"
    "paperless-admin-init"
  ];
  mediaServiceUnits = lib.concatStringsSep " " (map (name: "${name}.service") mediaServices);

  skipWhenExternalMissing = lib.genAttrs mediaServices (_: {
    # These services are useful only when the external media drive is mounted.
    # Do not let them pull mnt-external.mount into the boot transaction when
    # the drive is absent; skip them cleanly instead.
    unitConfig.ConditionPathExists = "/dev/disk/by-uuid/${driveUuid}";
    requires = lib.mkForce [];
    serviceConfig.TimeoutStartSec = "30s";
  });

  watchdogScript = pkgs.writeShellScript "external-drive-watchdog" ''
    # Only check if the mount is supposed to be active
    if ! ${expectedMountCheck} >/dev/null; then
      exit 0
    fi

    # Test write access
    if touch "${mountpoint}/.healthcheck" 2>/dev/null; then
      rm -f "${mountpoint}/.healthcheck"
      exit 0
    fi

    echo "Mount ${mountpoint} is unhealthy; stopping consumers before recovery"

    # Stop every service that may access the filesystem. A normal unmount must
    # succeed before fsck is allowed to touch the block device.
    if ! ${pkgs.systemd}/bin/systemctl stop ${mediaServiceUnits}; then
      echo "Failed to stop all external-drive consumers; refusing filesystem repair"
      exit 1
    fi

    if ! ${pkgs.util-linux}/bin/umount "${mountpoint}"; then
      echo "Normal unmount failed; filesystem may still be busy, refusing fsck"
      exit 1
    fi

    if ${expectedMountCheck} >/dev/null; then
      echo "Filesystem still appears mounted after unmount; refusing fsck"
      exit 1
    fi

    # Resolve the device only after consumers are stopped and the mount is gone.
    DEVICE=$(${pkgs.util-linux}/bin/blkid -U "${driveUuid}" 2>/dev/null)
    if [ -z "$DEVICE" ]; then
      echo "Device not present; services remain stopped"
      exit 1
    fi

    # e2fsck exit 0 means clean and 1 means errors were corrected. Any other
    # status requires manual recovery; never force answers or ignore failures.
    FSCK_STATUS=0
    ${pkgs.e2fsprogs}/bin/fsck.ext4 -p "$DEVICE" || FSCK_STATUS=$?
    if [ "$FSCK_STATUS" -gt 1 ]; then
      echo "Filesystem repair requires manual intervention (fsck status $FSCK_STATUS)"
      exit "$FSCK_STATUS"
    fi

    # Remount through systemd so its mount-unit state stays authoritative.
    if ! ${pkgs.systemd}/bin/systemctl start "${mountUnit}"; then
      echo "Failed to remount ${mountpoint}; services remain stopped"
      exit 1
    fi

    if ${expectedMountCheck} >/dev/null && touch "${mountpoint}/.healthcheck" 2>/dev/null; then
      rm -f "${mountpoint}/.healthcheck"
      echo "Recovery complete, restarting services"
      ${pkgs.systemd}/bin/systemctl restart --no-block ${mediaServiceUnits}
    else
      echo "Recovery verification failed; services remain stopped"
      exit 1
    fi
  '';
in {
  # Create dedicated group for external drive access
  users.groups.external = {
    gid = 1001;
  };

  # Mount external SanDisk Extreme drive (ext4)
  fileSystems."${mountpoint}" = {
    device = "/dev/disk/by-uuid/${driveUuid}";
    fsType = "ext4";
    options = [
      "nofail" # Don't fail boot if drive is not connected
      "noauto" # Do not try to mount during boot; services skip if absent
      "x-systemd.automount" # Mount on demand when the drive is present/accessed
      "x-systemd.device-timeout=5s" # Do not wait 90s for a missing USB disk
      "x-systemd.mount-timeout=15s"
      "errors=remount-ro" # Remount read-only on error
      "nodelalloc" # Reduce corruption risk on surprise removal
      "commit=3" # Shorter sync window for USB
      "noatime" # Fewer unnecessary writes
    ];
  };

  # Ensure the mount point and subdirectories exist with proper permissions
  systemd.tmpfiles.rules = [
    "d ${mountpoint} 0775 root external -"
    "d ${mountpoint}/media 0775 pcasaretto external -"
    "d ${mountpoint}/downloads 0775 pcasaretto external -"
  ];

  # Apply the external-drive guard to all media services and setup/exporter
  # oneshots. Several of those services are also enabled by multi-user.target,
  # and the setup oneshots contain polling loops; without this guard, a missing
  # USB disk can block the boot transaction and graphical.target.
  systemd.services =
    skipWhenExternalMissing
    // {
      # Mount and restart guarded services whenever the UUID symlink appears.
      # Remain active while the device exists so PathExists does not retrigger
      # this unit continuously. BindsTo resets it when the device disappears.
      external-drive-services-restart = {
        unitConfig.ConditionPathExists = "/dev/disk/by-uuid/${driveUuid}";
        description = "Mount external drive and restart dependent services";
        bindsTo = [deviceUnit];
        wants = [mountUnit];
        after = [deviceUnit mountUnit];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
        };
        script = ''
          if ! ${expectedMountCheck} >/dev/null; then
            echo "External drive did not mount; refusing to start dependent services"
            exit 1
          fi

          ${pkgs.coreutils}/bin/sleep 3
          ${pkgs.systemd}/bin/systemctl restart --no-block ${mediaServiceUnits}
        '';
      };

      # Watchdog: detect zombie mounts (kernel keeps broken mount alive after USB disconnect)
      # The bindsTo approach above can't catch this because systemd still sees the mount as active
      external-drive-watchdog = {
        unitConfig.ConditionPathExists = "/dev/disk/by-uuid/${driveUuid}";
        description = "Health check for external drive mount";
        after = [mountUnit];

        serviceConfig = {
          Type = "oneshot";
          ExecStart = watchdogScript;
        };
      };
    };

  systemd.paths.external-drive-services-restart = {
    description = "Watch for external drive attachment";
    wantedBy = ["multi-user.target"];
    pathConfig = {
      PathExists = "/dev/disk/by-uuid/${driveUuid}";
      Unit = "external-drive-services-restart.service";
    };
  };

  systemd.timers.external-drive-watchdog = {
    description = "Periodic health check for external drive";
    wantedBy = ["timers.target"];
    timerConfig = {
      OnBootSec = "60";
      OnUnitActiveSec = "30";
    };
  };

  # Disable USB autosuspend for SanDisk drives to prevent disconnects
  services.udev.extraRules = ''
    # Disable autosuspend for SanDisk USB devices
    ACTION=="add", SUBSYSTEM=="usb", ATTR{idVendor}=="0781", ATTR{power/autosuspend}="-1"
  '';
}
