{
  config,
  pkgs,
  ...
}: let
  ports = config.services.cyberspace.ports;
  haMcpPort = ports.ai.haMcp;
  tunnelHealthPort = ports.ai.openaiMcpTunnelHealth;
  haMcpUrl = "http://127.0.0.1:${toString haMcpPort}/mcp";
in {
  # Render secret-backed environment files at activation time. The placeholders
  # are substituted by sops-nix without putting secret values in the Nix store.
  sops.templates.ha-mcp-env = {
    content = ''
      HOMEASSISTANT_TOKEN=${config.sops.placeholder."home-assistant-mcp-token"}
    '';
    mode = "0400";
  };

  sops.templates.openai-mcp-tunnel-env = {
    content = ''
      CONTROL_PLANE_API_KEY=${config.sops.placeholder."openai-mcp-tunnel-api-key"}
      CONTROL_PLANE_TUNNEL_ID=${config.sops.placeholder."openai-mcp-tunnel-id"}
    '';
    mode = "0400";
  };

  # ha-mcp runs as a private, localhost-only MCP HTTP server. It is intentionally
  # not exposed through Caddy; OpenAI tunnel-client is the only intended remote path.
  virtualisation.oci-containers.containers.ha-mcp = {
    # v8.7.0 multi-arch index with linux/arm64; retain the v8 API contract.
    image = "ghcr.io/homeassistant-ai/ha-mcp@sha256:600677bbd7574dfb59682e40d6945f73fcc8852d3684b3671506602473942448";
    pull = "missing";
    cmd = ["ha-mcp-web"];
    environmentFiles = [config.sops.templates.ha-mcp-env.path];
    environment = {
      HOMEASSISTANT_URL = "http://127.0.0.1:${toString ports.smartHome.homeAssistant}";
      MCP_HOST = "127.0.0.1";
      MCP_PORT = toString haMcpPort;
      MCP_SECRET_PATH = "/mcp";
      BACKUP_HINT = "normal";
      ENABLE_TOOL_SEARCH = "true";
      TOOL_SEARCH_MAX_RESULTS = "5";
      LOG_LEVEL = "INFO";
    };
    extraOptions = [
      "--network=host"
      "--restart=no"
      "--cap-drop=ALL"
      "--security-opt=no-new-privileges"
      "--memory=512m"
      "--pids-limit=256"
    ];
  };

  systemd.services.podman-ha-mcp = {
    after = ["home-assistant.service"];
    wants = ["home-assistant.service"];
  };

  # Check application readiness rather than merely trusting that conmon and
  # the container process are alive. A failed endpoint is restarted once and
  # left failed/visible if it does not recover.
  systemd.services.container-health-check = {
    description = "Check Podman application endpoints";
    after = ["podman-ha-mcp.service" "podman-pihole.service"];
    wants = ["podman-ha-mcp.service" "podman-pihole.service"];
    serviceConfig.Type = "oneshot";
    script = ''
      probe() {
        local url="$1"
        local expected_code="$2"
        local code

        code=$(${pkgs.curl}/bin/curl --silent --show-error --output /dev/null \
          --write-out '%{http_code}' --max-time 5 "$url") || return 1
        [ "$code" = "$expected_code" ]
      }

      check_and_recover() {
        local unit="$1"
        local url="$2"
        local expected_code="$3"

        probe "$url" "$expected_code" && return 0

        echo "$unit endpoint failed; restarting it once"
        ${pkgs.systemd}/bin/systemctl restart "$unit"
        ${pkgs.coreutils}/bin/sleep 5
        probe "$url" "$expected_code"
      }

      failed=0
      check_and_recover podman-pihole.service http://127.0.0.1:${toString ports.apps.piholeWeb}/admin/ 200 || failed=1
      check_and_recover podman-ha-mcp.service http://127.0.0.1:${toString haMcpPort}/mcp 405 || failed=1
      exit "$failed"
    '';
  };

  systemd.timers.container-health-check = {
    description = "Periodic Podman application health checks";
    wantedBy = ["timers.target"];
    timerConfig = {
      OnActiveSec = "2m";
      OnUnitActiveSec = "5m";
      RandomizedDelaySec = "30s";
    };
  };

  # OpenAI Secure MCP Tunnel: outbound-only bridge from OpenAI to the private
  # ha-mcp localhost endpoint.
  systemd.services.openai-mcp-tunnel = {
    description = "OpenAI Secure MCP Tunnel for Home Assistant MCP";
    wantedBy = ["multi-user.target"];
    after = ["podman-ha-mcp.service" "network-online.target"];
    wants = ["podman-ha-mcp.service" "network-online.target"];

    environment = {
      HEALTH_LISTEN_ADDR = "127.0.0.1:${toString tunnelHealthPort}";
      LOG_LEVEL = "info";
    };

    script = ''
      exec ${pkgs.openai-tunnel-client}/bin/tunnel-client run \
        --control-plane.api-key env:CONTROL_PLANE_API_KEY \
        --mcp.server-url url=${haMcpUrl},channel=main \
        --health.listen-addr 127.0.0.1:${toString tunnelHealthPort}
    '';

    serviceConfig = {
      Type = "simple";
      EnvironmentFile = config.sops.templates.openai-mcp-tunnel-env.path;
      Restart = "always";
      RestartSec = "10s";
      DynamicUser = true;
      StateDirectory = "openai-mcp-tunnel";
      WorkingDirectory = "/var/lib/openai-mcp-tunnel";

      # Hardening: this process only needs outbound HTTPS and localhost access.
      NoNewPrivileges = true;
      PrivateTmp = true;
      ProtectSystem = "strict";
      ProtectHome = true;
      ProtectClock = true;
      ProtectControlGroups = true;
      ProtectHostname = true;
      ProtectKernelLogs = true;
      ProtectKernelModules = true;
      ProtectKernelTunables = true;
      RestrictNamespaces = true;
      RestrictRealtime = true;
      RestrictSUIDSGID = true;
      LockPersonality = true;
      MemoryDenyWriteExecute = true;
      SystemCallArchitectures = "native";
      SystemCallFilter = ["@system-service" "~@privileged"];
      RestrictAddressFamilies = ["AF_INET" "AF_INET6" "AF_UNIX"];
    };
  };
}
