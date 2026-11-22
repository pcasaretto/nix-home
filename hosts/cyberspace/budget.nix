{ config, lib, pkgs, ... }:
let
  cfg = config.services.cyberspace.budget;
  port = config.services.cyberspace.ports.apps.budget;
in {
  options.services.cyberspace.budget = {
    enable = lib.mkEnableOption "Cyberspace Budget API";
    environmentFile = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "Operator-managed EnvironmentFile containing API_TOKEN; never a Nix-store secret.";
    };
    keylessPreview.enable = lib.mkEnableOption "private-network keyless budget preview";
  };

  config = lib.mkIf cfg.enable {
    assertions = [{
      assertion = cfg.environmentFile != null;
      message = "services.cyberspace.budget.enable requires an operator-configured environmentFile with API_TOKEN";
    }];

    users.groups.cyberspace-budget = {};
    users.users.cyberspace-budget = {
      isSystemUser = true;
      group = "cyberspace-budget";
      description = "Unprivileged Cyberspace Budget API";
    };

    systemd.services.cyberspace-budget = {
      description = "Cyberspace Budget API";
      wantedBy = [ "multi-user.target" ];
      after = [ "local-fs.target" ];
      wants = [ "network.target" ];
      environment = {
        BUDGET_DB_PATH = "/var/lib/cyberspace-budget/budget.sqlite";
        PORT = toString port;
        BUDGET_KEYLESS_PREVIEW = if cfg.keylessPreview.enable then "true" else "false";
      };
      serviceConfig = {
        Type = "simple";
        User = "cyberspace-budget";
        Group = "cyberspace-budget";
        StateDirectory = "cyberspace-budget";
        StateDirectoryMode = "0700";
        EnvironmentFile = cfg.environmentFile;
        ExecStart = "${pkgs.cyberspace-budget}/bin/cyberspace-budget-api";
        Restart = "on-failure";
        RestartSec = "5s";
        UMask = "0077";
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictAddressFamilies = [ "AF_UNIX" "AF_INET" "AF_INET6" ];
        RestrictNamespaces = true;
        LockPersonality = true;
        CapabilityBoundingSet = "";
        AmbientCapabilities = "";
        SystemCallArchitectures = "native";
        ReadWritePaths = [ "/var/lib/cyberspace-budget" ];
        PrivateUsers = true;
      };
    };

    services.cyberspace.registeredServices.budget = {
      name = "Cyberspace Budget";
      description = "Private local-first household budget";
      url = "https://budget.${config.services.cyberspace.domain}";
      icon = "💰";
      enabled = true;
      port = port;
      tags = [ "finance" "productivity" ];
    };
  };
}
