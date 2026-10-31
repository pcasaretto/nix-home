{
  config,
  pkgs,
  ...
}: let
  inherit (config.services.cyberspace) ports;
  prometheusConfig = config.services.prometheus;
  grafanaPort = ports.frontend.grafana;
  dashboardDirectory = pkgs.linkFarm "cyberspace-grafana-dashboards" [
    {
      name = "homelab-overview.json";
      path = ./dashboards/homelab-overview.json;
    }
    {
      name = "media.json";
      path = ./dashboards/media.json;
    }
    {
      name = "home-assistant.json";
      path = ./dashboards/home-assistant.json;
    }
    {
      name = "logs.json";
      path = ./dashboards/logs.json;
    }
  ];
in {
  services.grafana = {
    enable = true;

    settings = {
      server = {
        # Listen on localhost only - Caddy proxies
        protocol = "http";
        http_addr = "127.0.0.1";
        http_port = grafanaPort;
        domain = "grafana.${config.services.cyberspace.domain}";
        root_url = "https://grafana.${config.services.cyberspace.domain}/";
      };

      # Security settings
      security = {
        admin_user = "admin";
        # Use sops-nix for password management
        admin_password = "$__file{${config.sops.secrets.grafana-admin-password.path}}";
        secret_key = "$__file{${config.sops.secrets.grafana-secret-key.path}}";
        disable_gravatar = true;
      };

      # Analytics
      analytics = {
        reporting_enabled = false;
        check_for_updates = false;
      };

      # Allow anonymous viewing (since it's Tailscale-only)
      # Read-only access for convenience on trusted network
      "auth.anonymous" = {
        enabled = true;
        org_role = "Viewer"; # Read-only for anonymous
      };
    };

    # Declarative datasource configuration
    provision = {
      enable = true;

      datasources.settings.datasources = [
        {
          name = "Prometheus";
          uid = "PBFA97CFB590B2093";
          type = "prometheus";
          access = "proxy";
          # Updated: Prometheus no longer has /prometheus prefix
          url = "http://${prometheusConfig.listenAddress}:${toString prometheusConfig.port}";
          isDefault = true;
          jsonData = {
            timeInterval = "15s";
            httpMethod = "POST";
          };
        }
        {
          name = "Loki";
          uid = "P8E80F9AEF21F6940";
          type = "loki";
          access = "proxy";
          url = "http://127.0.0.1:${toString ports.monitoring.loki}";
          jsonData = {
            maxLines = 1000;
          };
        }
      ];

      # Provision default dashboards
      dashboards.settings = {
        apiVersion = 1;
        providers = [
          {
            name = "default";
            orgId = 1;
            folder = "";
            type = "file";
            disableDeletion = false;
            updateIntervalSeconds = 10;
            allowUiUpdates = false;
            options.path = dashboardDirectory;
          }
        ];
      };
    };
  };

  # Ensure Grafana starts after Prometheus and Loki
  systemd.services.grafana = {
    after = ["prometheus.service" "loki.service" "network-online.target"];
    wants = ["network-online.target"];
  };
}
