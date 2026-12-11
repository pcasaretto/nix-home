{
  config,
  pkgs,
  lib,
  ...
}: let
  cfg = config.services.cyberspace.subtitleManager;
  package = pkgs.subtitle-manager;
  socket = "/run/subtitle-manager/control.sock";
  accounts = config.sops.secrets.subtitle-manager-accounts.path;
  runtimeEnv = {
    SUBS_SOCKET = socket;
    SUBS_DB = "/var/lib/subtitle-manager/jobs.sqlite3";
    SUBS_TV_ROOT = "/mnt/external/media/tv";
    SUBS_MOVIE_ROOT = "/mnt/external/media/movies";
    SUBS_SONARR_URL = "http://127.0.0.1:${toString config.services.cyberspace.ports.media.sonarr}";
    SUBS_RADARR_URL = "http://127.0.0.1:${toString config.services.cyberspace.ports.media.radarr}";
    SUBS_OPENWEBUI_URL = "http://127.0.0.1:${toString config.services.cyberspace.ports.apps.openWebUI}";
    SUBS_MODEL = cfg.model;
    SUBS_THRESHOLD = toString cfg.threshold;
    TMPDIR = "/run/subtitle-manager";
  };
  mkArrSetup = kind: keyPath: {
    description = "Register Subtitle Manager ${kind} import hook";
    wantedBy = ["multi-user.target"];
    after = ["subtitle-manager.service" "${kind}.service"];
    requires = ["subtitle-manager.service" "${kind}.service"];
    environment = {
      SUBS_SOCKET = socket;
      "SUBS_${lib.toUpper kind}_URL" = "http://127.0.0.1:${toString config.services.cyberspace.ports.media.${kind}}";
    };
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      User = "subtitle-manager";
      LoadCredential = ["${kind}-api-key:${keyPath}"];
      ExecStart = "${package}/bin/subs-arr-setup ${kind} ${package}/bin/subs-arr-hook";
      TimeoutStartSec = "75s";
      ProtectSystem = "strict";
      ProtectHome = true;
      PrivateTmp = true;
      NoNewPrivileges = true;
    };
  };
in {
  options.services.cyberspace.subtitleManager = {
    model = lib.mkOption {
      type = lib.types.str;
      default = "accounts/fireworks/models/deepseek-v4p1-flash-1017";
      description = "Exact Open WebUI model identifier, including any connection prefix.";
    };
    threshold = lib.mkOption {
      type = lib.types.ints.between 0 100;
      default = 85;
      description = "Minimum admissible non-hash subtitle match score.";
    };
  };

  config = {
    environment.systemPackages = [package];
    users.groups.subtitle-control = {};
    users.users.subtitle-manager = {
      isSystemUser = true;
      group = "subtitle-control";
      extraGroups = ["media"];
    };
    # Map the socket's supplementary GID without granting host capabilities.
    systemd.services.sonarr.serviceConfig = {
      SupplementaryGroups = ["subtitle-control"];
      PrivateUsers = lib.mkForce "identity";
    };
    systemd.services.radarr.serviceConfig = {
      SupplementaryGroups = ["subtitle-control"];
      PrivateUsers = lib.mkForce "identity";
    };
    users.users.pcasaretto.extraGroups = ["subtitle-control"];

    systemd.services.subtitle-manager = {
      description = "Sonarr/Radarr subtitle manager worker";
      wantedBy = ["multi-user.target"];
      after = ["network.target" "mnt-external.mount"];
      requires = ["mnt-external.mount"];
      environment = runtimeEnv;
      serviceConfig = {
        Type = "simple";
        User = "subtitle-manager";
        Group = "subtitle-control";
        SupplementaryGroups = ["media"];
        RuntimeDirectory = "subtitle-manager";
        RuntimeDirectoryMode = "0750";
        StateDirectory = "subtitle-manager";
        StateDirectoryMode = "0700";
        UMask = "0007";
        LoadCredential = [
          "sonarr-api-key:${config.sops.secrets.sonarr-api-key.path}"
          "radarr-api-key:${config.sops.secrets.radarr-api-key.path}"
          "accounts:${accounts}"
        ];
        ExecStart = "${package}/bin/subs-worker";
        Restart = "on-failure";
        ProtectSystem = "strict";
        ProtectHome = true;
        NoNewPrivileges = true;
        ReadWritePaths = ["/run/subtitle-manager" "/var/lib/subtitle-manager" "/mnt/external/media/tv" "/mnt/external/media/movies"];
      };
    };
    systemd.services.subtitle-manager-sonarr-setup = mkArrSetup "sonarr" config.sops.secrets.sonarr-api-key.path;
    systemd.services.subtitle-manager-radarr-setup = mkArrSetup "radarr" config.sops.secrets.radarr-api-key.path;
  };
}
