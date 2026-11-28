{
  config,
  pkgs,
  ...
}: let
  inherit (config.services.cyberspace) domain ports;
  python = pkgs.python3.withPackages (ps: [ps.pyyaml]);
  ffmpeg = pkgs.ffmpeg-headless;
  autotranslateEnv = {
    HOME = "/home/pcasaretto";
    BAZARR_MEDIA_ROOT = "/mnt/external/media";
    BAZARR_AUTOTRANSLATE_TARGET = "pt-BR";
    BAZARR_AUTOTRANSLATE_SOURCE = "en";
    BAZARR_AUTOTRANSLATE_MODEL = "fireworks/deepseek-v4.1-flash-1017";
    BAZARR_AUTOTRANSLATE_MAX_ITEMS = "2";
    BAZARR_AUTOTRANSLATE_TIMEOUT = "180";
    BAZARR_FFPROBE = "${ffmpeg}/bin/ffprobe";
    BAZARR_FFMPEG = "${ffmpeg}/bin/ffmpeg";
  };
in {
  services.bazarr = {
    enable = true;
    openFirewall = false;
    listenPort = ports.media.bazarr;
    user = "bazarr";
    group = "media";
    dataDir = "/var/lib/bazarr";
  };

  users.users.bazarr.extraGroups = ["external"];
  sops.secrets.sonarr-api-key.restartUnits = ["bazarr.service"];
  sops.secrets.radarr-api-key.restartUnits = ["bazarr.service"];
  systemd.services.bazarr = {
    after = ["mnt-external.mount" "sonarr.service" "radarr.service"];
    serviceConfig = {
      LoadCredential = [
        "sonarr-api-key:${config.sops.secrets.sonarr-api-key.path}"
        "radarr-api-key:${config.sops.secrets.radarr-api-key.path}"
      ];
      SupplementaryGroups = ["external"];
      UMask = "0002";
    };
    # The upstream module has no bind-address option. Preserve UI settings
    # while enforcing loopback-only access and local *arr connections on every
    # start. Keys are read at runtime, never embedded in the Nix store.
    preStart = ''
      ${python}/bin/python - <<'PY'
      import os
      from pathlib import Path
      import yaml

      path = Path("${config.services.bazarr.dataDir}/config/config.yaml")
      path.parent.mkdir(parents=True, exist_ok=True)
      settings = yaml.safe_load(path.read_text()) if path.exists() else {}
      settings = settings or {}
      settings.setdefault("general", {})["ip"] = "127.0.0.1"
      credentials = Path(os.environ["CREDENTIALS_DIRECTORY"])
      for name, port in (("sonarr", ${toString ports.media.sonarr}), ("radarr", ${toString ports.media.radarr})):
          key = (credentials / f"{name}-api-key").read_text().strip()
          if not key:
              raise ValueError(f"Empty {name} API credential")
          settings["general"][f"use_{name}"] = True
          settings.setdefault(name, {}).update({
              "ip": "127.0.0.1", "port": port, "ssl": False,
              "base_url": "/", "apikey": key,
          })
      temporary = path.with_suffix(".yaml.tmp")
      # Protect the temporary file even with the service's shared-media umask.
      with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as stream:
          yaml.safe_dump(settings, stream)
      temporary.chmod(0o600)
      os.replace(temporary, path)
      PY
    '';
  };

  sops.secrets.telegram-token.restartUnits = ["bazarr-telegram-setup.service"];
  sops.secrets.clawdbot-telegram-chat-id.restartUnits = ["bazarr-telegram-setup.service"];
  systemd.services.bazarr-telegram-setup = {
    description = "Configure Bazarr Telegram notifications";
    wantedBy = ["multi-user.target" "bazarr.service"];
    requires = ["nas-storage-init.service"];
    wants = ["bazarr.service"];
    after = ["bazarr.service"];
    environment = {
      BAZARR_DATA_DIR = config.services.bazarr.dataDir;
      BAZARR_PORT = toString ports.media.bazarr;
    };
    serviceConfig = {
      Type = "oneshot";
      User = "bazarr";
      Group = "media";
      TimeoutStartSec = "90s";
      LoadCredential = [
        "telegram-token:${config.sops.secrets.telegram-token.path}"
        "telegram-chat-id:${config.sops.secrets.clawdbot-telegram-chat-id.path}"
      ];
      ExecStart = "${python}/bin/python ${./bazarr-notifications.py}";
    };
  };

  # Bazarr only translates subtitles that already exist as external files. It
  # never falls back to an embedded English track when a pt-BR subtitle is
  # missing. This companion job fills that gap with a cheap model through the
  # omp harness and leaves Bazarr to index the result on its next disk scan.
  systemd.services.bazarr-autotranslate = {
    description = "Translate missing pt-BR subtitles from English with omp";
    requires = ["mnt-external.mount" "nas-storage-init.service"];
    after = ["mnt-external.mount" "nas-storage-init.service" "bazarr.service"];
    path = [pkgs.omp ffmpeg pkgs.coreutils];
    environment = autotranslateEnv;
    serviceConfig = {
      Type = "oneshot";
      User = "pcasaretto";
      Group = "users";
      SupplementaryGroups = ["media" "external"];
      TimeoutStartSec = "1h";
      Nice = 10;
      IOSchedulingClass = "idle";
      PrivateTmp = true;
      NoNewPrivileges = true;
    };
    script = "${python}/bin/python ${./bazarr-autotranslate.py}";
  };

  systemd.timers.bazarr-autotranslate = {
    description = "Periodically translate missing pt-BR subtitles";
    wantedBy = ["timers.target"];
    timerConfig = {
      OnCalendar = "hourly";
      RandomizedDelaySec = "10m";
      Persistent = true;
    };
  };

  # Sonarr/Radarr call the Custom Script hook on import. It drops the media
  # path in a local spool; this path unit reacts immediately, so a new episode
  # does not wait for the hourly backlog scan.
  systemd.tmpfiles.rules = [
    "d /var/lib/bazarr-autotranslate 0755 pcasaretto media -"
    "d /var/lib/bazarr-autotranslate/queue 2775 pcasaretto media -"
  ];

  systemd.services.bazarr-autotranslate-queue = {
    description = "Translate newly imported media for Bazarr";
    requires = ["mnt-external.mount" "nas-storage-init.service"];
    after = ["mnt-external.mount" "nas-storage-init.service" "bazarr.service"];
    path = [pkgs.omp ffmpeg pkgs.coreutils pkgs.findutils];
    environment = autotranslateEnv;
    serviceConfig = {
      Type = "oneshot";
      User = "pcasaretto";
      Group = "users";
      SupplementaryGroups = ["media" "external"];
      TimeoutStartSec = "2h";
      Nice = 10;
      IOSchedulingClass = "idle";
      PrivateTmp = true;
      NoNewPrivileges = true;
    };
    script = ''
      set -euo pipefail
      queue=/var/lib/bazarr-autotranslate/queue
      while true; do
        mapfile -d "" entries < <(find "$queue" -maxdepth 1 -type f -name '*.path' -print0)
        if [ "''${#entries[@]}" -eq 0 ]; then
          break
        fi
        for entry in "''${entries[@]}"; do
          video=$(head -n 1 "$entry")
          if [ -n "$video" ]; then
            ${python}/bin/python ${./bazarr-autotranslate.py} \
              --only "$video" --max-items 1 --min-size-mb 0 || true
          fi
          rm -f "$entry"
        done
      done
    '';
  };

  systemd.paths.bazarr-autotranslate-queue = {
    description = "Watch for imported media that needs pt-BR translation";
    wantedBy = ["multi-user.target"];
    pathConfig = {
      DirectoryNotEmpty = "/var/lib/bazarr-autotranslate/queue";
      Unit = "bazarr-autotranslate-queue.service";
    };
  };

  services.cyberspace.registeredServices.bazarr = {
    name = "Bazarr";
    description = "Subtitle manager for Sonarr and Radarr";
    url = "https://bazarr.${domain}";
    icon = "💬";
    enabled = true;
    port = ports.media.bazarr;
    tags = ["media" "subtitles"];
  };

  services.caddy.virtualHosts."bazarr.${domain}".extraConfig = ''
    ${config.services.cyberspace.tlsConfig}
    reverse_proxy http://127.0.0.1:${toString ports.media.bazarr}
  '';
}
