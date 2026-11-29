{
  config,
  pkgs,
  ...
}: let
  inherit (config.services.cyberspace) domain;
  inherit (config.services.cyberspace) ports;
  port = ports.media.sublarr;
in {
  # Sublarr is UI-first: the database under /var/lib/sublarr holds providers,
  # profiles and credentials. The Nix module owns lifecycle, storage, network
  # binding and the reverse proxy; the application owns its settings.
  virtualisation.oci-containers.containers.sublarr = {
    # v1.21.3 multi-arch index; linux/arm64 present.
    image = "ghcr.io/abrechen2/sublarr@sha256:298ba4ee0cd5d887d53de7ef75fa2e6e87c56e6a7c40a2c847c0c9e337aad310";
    pull = "missing";

    # Host networking is required because Sonarr, Radarr and Jellyfin bind to
    # loopback only. The overridden command keeps Sublarr loopback-only too;
    # Caddy is the only route from the LAN/tailnet.
    extraOptions = [
      "--network=host"
      "--memory=1g"
      "--pids-limit=512"
      "--security-opt=no-new-privileges"
    ];

    cmd = [
      "gunicorn"
      "--bind"
      "127.0.0.1:${toString port}"
      "--worker-class"
      "gthread"
      "--workers"
      "1"
      "--threads"
      "100"
      "--timeout"
      "7200"
      "--graceful-timeout"
      "15"
      "--access-logfile"
      "-"
      "--access-logformat"
      "%(h)s %(t)s \"%(m)s %(U)s\" %(s)s %(b)s %(D)sus"
      "app:create_app()"
    ];

    environment = {
      PUID = "1000";
      PGID = "1002";
      SUBLARR_MEDIA_PATH = "/media";
      SUBLARR_CONFIG_DIR = "/config";
      SUBLARR_PORT = toString port;
      # Keep the scheduler off until Bazarr is retired. Manual UI searches and
      # explicit jobs still work; the two writers do not race by default.
      SUBLARR_SCHEDULER_ROLE = "disabled";
      SUBLARR_STATS_ENDPOINT = "";
      SUBLARR_LOG_LEVEL = "INFO";
    };

    volumes = [
      "/var/lib/sublarr:/config:rw"
      "/mnt/external/media:/media:rw"
    ];

    autoStart = true;
  };

  systemd.tmpfiles.rules = [
    "d /var/lib/sublarr 0750 pcasaretto media -"
  ];

  # Preserve the settings already exercised by the rootless trial container.
  # This is a one-time migration; a fresh install simply starts empty.
  systemd.services.sublarr-bootstrap = {
    description = "Seed Sublarr state from the trial instance";
    wantedBy = ["multi-user.target"];
    before = ["podman-sublarr.service"];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
    };
    script = ''
      set -euo pipefail
      src=/home/pcasaretto/.local/share/sublarr/config
      dst=/var/lib/sublarr
      if [ ! -e "$dst/sublarr.db" ] && [ -e "$src/sublarr.db" ]; then
        ${pkgs.coreutils}/bin/cp -a "$src/." "$dst/"
        ${pkgs.coreutils}/bin/chown -R 1000:1002 "$dst"
        ${pkgs.coreutils}/bin/chmod 0700 "$dst"
      fi
    '';
  };

  systemd.services.podman-sublarr = {
    requires = ["mnt-external.mount" "nas-storage-init.service" "sublarr-bootstrap.service"];
    after = [
      "mnt-external.mount"
      "nas-storage-init.service"
      "sublarr-bootstrap.service"
      "network-online.target"
      "sonarr.service"
      "radarr.service"
    ];
  };

  # The UI owns provider/profile state, but the loopback *arr connections are
  # host policy: recreate them from sops if the database was replaced or the
  # user removed one while testing.
  systemd.services.sublarr-setup = {
    description = "Ensure Sublarr Arr connections";
    wantedBy = ["multi-user.target"];
    requires = ["podman-sublarr.service"];
    after = ["podman-sublarr.service"];
    environment.SUBLARR_URL = "http://127.0.0.1:${toString port}";
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      LoadCredential = [
        "sonarr-api-key:${config.sops.secrets.sonarr-api-key.path}"
        "radarr-api-key:${config.sops.secrets.radarr-api-key.path}"
      ];
    };
    script = "${pkgs.python3}/bin/python ${./sublarr-setup.py}";
  };

  services.cyberspace.registeredServices.sublarr = {
    name = "Sublarr";
    description = "Subtitle manager for Sonarr and Radarr";
    url = "https://sublarr.${domain}";
    icon = "💬";
    enabled = true;
    port = port;
    tags = ["media" "subtitles"];
  };

  services.caddy.virtualHosts."sublarr.${domain}" = {
    extraConfig = ''
      ${config.services.cyberspace.tlsConfig}

      # Passwordless: the subdomain is reachable only from the tailnet, the
      # local LAN, and localhost. Sublarr's own UI auth stays unconfigured.
      @private remote_ip 127.0.0.1/32 ::1/128 100.64.0.0/10 fd7a:115c:a1e0::/48 192.168.4.0/22
      handle @private {
        reverse_proxy http://127.0.0.1:${toString port}
      }
      respond 403
    '';
  };
}
