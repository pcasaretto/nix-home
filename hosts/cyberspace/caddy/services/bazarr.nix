{
  config,
  pkgs,
  ...
}: let
  inherit (config.services.cyberspace) domain ports;
  python = pkgs.python3.withPackages (ps: [ps.pyyaml]);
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
    unitConfig.ConditionPathExists = config.systemd.services.bazarr.unitConfig.ConditionPathExists;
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
