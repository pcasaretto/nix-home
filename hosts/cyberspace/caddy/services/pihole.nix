{
  config,
  pkgs,
  ...
}: let
  inherit (config.services.cyberspace) domain;
  inherit (config.services.cyberspace) ports;
  piholeWebPort = ports.apps.piholeWeb;
  piholeDnsPort = ports.dns.pihole;
  backupDirectory = "/mnt/external/backups/cyberspace/pihole";
  localBackupDirectory = "/var/lib/pihole-backups-pending";
  backupScript = pkgs.writeShellScript "pihole-backup" ''
    set -euo pipefail

    ${pkgs.coreutils}/bin/install -d -m 0700 "${localBackupDirectory}"

    was_active=0
    if ${pkgs.systemd}/bin/systemctl is-active --quiet podman-pihole.service; then
      was_active=1
      restart_pihole() {
        if [ "$was_active" -eq 1 ]; then
          ${pkgs.systemd}/bin/systemctl start podman-pihole.service
        fi
      }
      trap restart_pihole EXIT
      ${pkgs.systemd}/bin/systemctl stop podman-pihole.service
    fi

    timestamp=$(${pkgs.coreutils}/bin/date -u +%Y%m%dT%H%M%SZ)
    archive="${localBackupDirectory}/pihole-$timestamp.tar.zst"
    ${pkgs.gnutar}/bin/tar -I ${pkgs.zstd}/bin/zstd -cf "$archive.tmp" -C /var/lib pihole
    ${pkgs.coreutils}/bin/mv "$archive.tmp" "$archive"

    if [ "$was_active" -eq 1 ]; then
      restart_pihole
    fi
    trap - EXIT

    # Pi-hole is back online before any NAS I/O, so a hard-mounted NFS stall
    # cannot prolong DNS downtime. Retain local archives if upload/verification
    # fails so the next run can retry them.
    ${pkgs.coreutils}/bin/install -d -m 0700 "${backupDirectory}"
    for archive in "${localBackupDirectory}"/pihole-*.tar.zst; do
      [ -f "$archive" ] || continue
      ${pkgs.rsync}/bin/rsync --archive --no-owner --no-group --partial -- "$archive" "${backupDirectory}/"
      target="${backupDirectory}/$(basename "$archive")"
      ${pkgs.diffutils}/bin/cmp -s "$archive" "$target" || {
        echo "Pi-hole backup verification failed: $target"
        exit 1
      }
      ${pkgs.coreutils}/bin/rm -f "$archive"
    done

    # Retain a long rollback window; some older archives exist only on the NAS.
    ${pkgs.findutils}/bin/find "${backupDirectory}" -type f -name 'pihole-*.tar.zst' -mtime +60 -delete
  '';
in {
  # Enable OCI container runtime
  virtualisation.oci-containers = {
    backend = "podman";

    containers.pihole = {
      # 2026.10.1 (multi-arch index; linux/arm64 present). Security fixes in 2026.10.0.
      image = "docker.io/pihole/pihole@sha256:30f803ad5dd60ff96cc0a63008a2e9271af481c1b0399a182192b2e91152c1f9";

      ports = [
        "${toString piholeDnsPort}:53/tcp"
        "${toString piholeDnsPort}:53/udp"
        "127.0.0.1:${toString piholeWebPort}:80/tcp"
      ];

      environment = {
        TZ = "America/Sao_Paulo";
        PIHOLE_DNS_ = "1.1.1.1;1.0.0.1;8.8.8.8;8.8.4.4";
        FTLCONF_webserver_api_password = "";
        VIRTUAL_HOST = "pihole.local";
        QUERY_LOGGING = "true";
        IPv6 = "false";
        FTLCONF_dns_listeningMode = "ALL";
        # Pi-hole v6 supports declarative custom dnsmasq lines directly.
        FTLCONF_misc_etc_dnsmasq_d = "false";
        FTLCONF_misc_dnsmasq_lines = "address=/cyberspace.pcasaretto.com/192.168.4.34";
      };

      volumes = [
        "/var/lib/pihole/pihole:/etc/pihole"
        "/var/lib/pihole/dnsmasq.d:/etc/dnsmasq.d"
      ];

      autoStart = true;

      extraOptions = [
        "--dns=1.1.1.1"
        "--memory=1g"
        "--pids-limit=512"
      ];
    };
  };

  systemd.tmpfiles.rules = [
    "d /var/lib/pihole 0755 root root -"
    "d /var/lib/pihole/pihole 0755 root root -"
    "d /var/lib/pihole/dnsmasq.d 0755 root root -"
    "d /var/lib/pihole-backups-pending 0700 root root -"
  ];

  # Archive Pi-hole's internal-SSD state locally, restart DNS promptly, then
  # upload and verify the archive on the NAS.
  systemd.services.pihole-backup = {
    description = "Back up Pi-hole state to the NAS";
    requires = ["mnt-external.mount"];
    after = ["mnt-external.mount" "nas-storage-init.service" "podman-pihole.service"];
    serviceConfig = {
      Type = "oneshot";
      ExecStart = backupScript;
    };
  };

  systemd.timers.pihole-backup = {
    description = "Daily Pi-hole state backup";
    wantedBy = ["timers.target"];
    timerConfig = {
      OnCalendar = "*-*-* 04:30:00";
      Persistent = true;
      RandomizedDelaySec = "15m";
    };
  };

  # Pi-hole DNS is reachable only from the trusted home LAN and tailnet, not
  # indiscriminately through every interface.
  networking.firewall.interfaces.wlan0.allowedTCPPorts = [piholeDnsPort];
  networking.firewall.interfaces.wlan0.allowedUDPPorts = [piholeDnsPort];
  networking.firewall.interfaces.tailscale0.allowedTCPPorts = [piholeDnsPort];
  networking.firewall.interfaces.tailscale0.allowedUDPPorts = [piholeDnsPort];

  # Register in service registry
  services.cyberspace.registeredServices.pihole = {
    name = "Pi-hole";
    description = "Network-wide ad blocking via DNS - blocks ads and trackers";
    url = "https://pihole.${domain}";
    icon = "🛡️";
    enabled = true;
    port = piholeWebPort;
    tags = ["dns" "security" "privacy" "network"];
  };

  # Configure Caddy reverse proxy - much simpler with subdomain!
  # No more sub_filter hacks needed
  services.caddy.virtualHosts."pihole.${domain}" = {
    extraConfig = ''
      ${config.services.cyberspace.tlsConfig}
      # Redirect root to admin interface
      redir / /admin/ permanent

      reverse_proxy http://127.0.0.1:${toString piholeWebPort} {
        transport http {
          read_timeout 300s
        }
      }
    '';
  };
}
