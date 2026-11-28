{
  config,
  lib,
  pkgs,
  ...
}: let
  inherit (config.services.cyberspace) domain;
  inherit (config.services.cyberspace) ports;
in {
  # Enable Radarr movie management - NO urlbase needed with subdomain
  services.radarr = {
    enable = true;
    openFirewall = false;
    user = "radarr";
    group = "media";
    dataDir = "/var/lib/radarr";
    # Removed: settings.server.urlbase = "/radarr"
  };

  # Set API key from sops and disable authentication
  systemd.services.radarr.preStart = ''
        CONFIG_FILE="/var/lib/radarr/config.xml"
        API_KEY=$(cat ${config.sops.secrets.radarr-api-key.path})

        if [ -f "$CONFIG_FILE" ]; then
          sed -i '/<AuthenticationMethod>/d' "$CONFIG_FILE"
          sed -i '/<ApiKey>/d' "$CONFIG_FILE"
          sed -i '/<BindAddress>/d' "$CONFIG_FILE"
          # Also remove any existing UrlBase
          sed -i '/<UrlBase>/d' "$CONFIG_FILE"
          sed -i 's|</Config>|  <AuthenticationMethod>External</AuthenticationMethod>\n</Config>|' "$CONFIG_FILE"
          sed -i "s|</Config>|  <ApiKey>$API_KEY</ApiKey>\n</Config>|" "$CONFIG_FILE"
          sed -i 's|</Config>|  <BindAddress>127.0.0.1</BindAddress>\n</Config>|' "$CONFIG_FILE"
        else
          cat > "$CONFIG_FILE" << EOF
    <Config>
      <ApiKey>$API_KEY</ApiKey>
      <BindAddress>127.0.0.1</BindAddress>
      <AuthenticationMethod>External</AuthenticationMethod>
    </Config>
    EOF
        fi
  '';

  # Configure Transmission as download client via API
  systemd.services.radarr-setup = {
    description = "Configure Radarr download client";
    after = ["radarr.service"];
    wantedBy = ["multi-user.target"];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      User = "radarr";
    };
    script = ''
      until [ -f /var/lib/radarr/config.xml ]; do
        sleep 1
      done
      sleep 3

      API_KEY=$(cat ${config.sops.secrets.radarr-api-key.path})

      if [ -z "$API_KEY" ]; then
        echo "Failed to get API key from sops"
        exit 1
      fi

      # Updated: API URL no longer has /radarr prefix
      until ${pkgs.curl}/bin/curl -sf http://127.0.0.1:${toString ports.media.radarr}/api/v3/system/status -H "X-Api-Key: $API_KEY" > /dev/null; do
        sleep 2
      done

      if ! ${pkgs.curl}/bin/curl -sf http://127.0.0.1:${toString ports.media.radarr}/api/v3/downloadclient -H "X-Api-Key: $API_KEY" | ${pkgs.jq}/bin/jq -e '.[] | select(.name == "Transmission")' > /dev/null 2>&1; then
        ${pkgs.curl}/bin/curl -sf -X POST http://127.0.0.1:${toString ports.media.radarr}/api/v3/downloadclient \
          -H "Content-Type: application/json" \
          -H "X-Api-Key: $API_KEY" \
          -d '{
            "enable": true,
            "protocol": "torrent",
            "priority": 1,
            "name": "Transmission",
            "fields": [
              {"name": "host", "value": "127.0.0.1"},
              {"name": "port", "value": ${toString ports.apps.transmission}},
              {"name": "urlBase", "value": "/transmission/"},
              {"name": "username", "value": ""},
              {"name": "password", "value": ""},
              {"name": "category", "value": "radarr"},
              {"name": "addPaused", "value": false}
            ],
            "implementationName": "Transmission",
            "implementation": "Transmission",
            "configContract": "TransmissionSettings",
            "tags": []
          }' && echo "Transmission configured successfully" || echo "Failed to configure Transmission"
      else
        echo "Transmission already configured"
      fi

      # Enqueue imported movies for the pt-BR fallback translator.
      HOOK_NAME="Bazarr Autotranslate"
      HOOK_PATH="${./bazarr-autotranslate-import.sh}"
      EXISTING=$(${pkgs.curl}/bin/curl -sf http://127.0.0.1:${toString ports.media.radarr}/api/v3/notification -H "X-Api-Key: $API_KEY" | ${pkgs.jq}/bin/jq -c --arg name "$HOOK_NAME" '.[] | select(.name == $name)' 2>/dev/null || true)
      EXISTING_ID=$(printf '%s' "$EXISTING" | ${pkgs.jq}/bin/jq -r '.id // empty' 2>/dev/null || true)
      EXISTING_PATH=$(printf '%s' "$EXISTING" | ${pkgs.jq}/bin/jq -r '[.fields[]? | select(.name == "path") | .value][0] // empty' 2>/dev/null || true)
      if [ -n "$EXISTING_ID" ] && [ "$EXISTING_PATH" = "$HOOK_PATH" ]; then
        echo "Autotranslate hook already configured"
      else
        if [ -n "$EXISTING_ID" ]; then
          ${pkgs.curl}/bin/curl -sf -X DELETE "http://127.0.0.1:${toString ports.media.radarr}/api/v3/notification/$EXISTING_ID" -H "X-Api-Key: $API_KEY" > /dev/null || true
        fi
        PAYLOAD=$(${pkgs.jq}/bin/jq -n --arg name "$HOOK_NAME" --arg path "$HOOK_PATH" '{
          name: $name,
          implementation: "CustomScript",
          implementationName: "Custom Script",
          configContract: "CustomScriptSettings",
          fields: [
            {name: "path", value: $path},
            {name: "arguments", value: ""}
          ],
          onDownload: true,
          onUpgrade: true
        }')
        ${pkgs.curl}/bin/curl -sf -X POST http://127.0.0.1:${toString ports.media.radarr}/api/v3/notification \
          -H "Content-Type: application/json" \
          -H "X-Api-Key: $API_KEY" \
          -d "$PAYLOAD" && echo "Autotranslate hook configured" || echo "Failed to configure autotranslate hook"
      fi
    '';
  };

  # Register Radarr with Prowlarr for automatic indexer syncing
  systemd.services.radarr-prowlarr-sync = {
    description = "Register Radarr with Prowlarr";
    after = ["radarr.service" "prowlarr.service"];
    wantedBy = ["multi-user.target"];

    restartTriggers = [
      config.sops.secrets.radarr-api-key.path
      config.sops.secrets.prowlarr-api-key.path
    ];

    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      User = "radarr";
    };
    script = ''
      until [ -f /var/lib/radarr/config.xml ] && [ -f /var/lib/prowlarr/config.xml ]; do
        sleep 1
      done
      sleep 3

      RADARR_KEY=$(cat ${config.sops.secrets.radarr-api-key.path})
      PROWLARR_KEY=$(cat ${config.sops.secrets.prowlarr-api-key.path})

      if [ -z "$RADARR_KEY" ] || [ -z "$PROWLARR_KEY" ]; then
        echo "Failed to get API keys from sops"
        exit 1
      fi

      # Updated: API URL no longer has /prowlarr prefix
      until ${pkgs.curl}/bin/curl -sf http://127.0.0.1:${toString ports.media.prowlarr}/api/v1/system/status -H "X-Api-Key: $PROWLARR_KEY" > /dev/null; do
        sleep 2
      done

      echo "Checking for existing Radarr registrations..."
      ${pkgs.curl}/bin/curl -sf http://127.0.0.1:${toString ports.media.prowlarr}/api/v1/applications -H "X-Api-Key: $PROWLARR_KEY" | \
        ${pkgs.jq}/bin/jq -r '.[] | select(.name == "Radarr") | .id' | while read id; do
        echo "Deleting existing registration (ID: $id)..."
        ${pkgs.curl}/bin/curl -sf -X DELETE "http://127.0.0.1:${toString ports.media.prowlarr}/api/v1/applications/$id" \
          -H "X-Api-Key: $PROWLARR_KEY"
        echo "Deleted registration $id"
      done

      echo "Creating fresh Radarr registration with Prowlarr..."
      # Updated: baseUrl and prowlarrUrl no longer have subpath prefixes
      RESPONSE=$(${pkgs.curl}/bin/curl -w "\nHTTP_CODE:%{http_code}" -X POST http://127.0.0.1:${toString ports.media.prowlarr}/api/v1/applications \
        -H "Content-Type: application/json" \
        -H "X-Api-Key: $PROWLARR_KEY" \
        -d "{
          \"name\": \"Radarr\",
          \"syncLevel\": \"fullSync\",
          \"implementation\": \"Radarr\",
          \"configContract\": \"RadarrSettings\",
          \"fields\": [
            {\"name\": \"prowlarrUrl\", \"value\": \"http://127.0.0.1:${toString ports.media.prowlarr}\"},
            {\"name\": \"baseUrl\", \"value\": \"http://127.0.0.1:${toString ports.media.radarr}\"},
            {\"name\": \"apiKey\", \"value\": \"$RADARR_KEY\"},
            {\"name\": \"syncCategories\", \"value\": [2000,2010,2020,2030,2040,2045,2050,2060,2070,2080]}
          ],
          \"tags\": []
        }" 2>&1)

      HTTP_CODE=$(echo "$RESPONSE" | grep "HTTP_CODE:" | cut -d: -f2)
      BODY=$(echo "$RESPONSE" | grep -v "HTTP_CODE:")

      if [ "$HTTP_CODE" = "201" ] || [ "$HTTP_CODE" = "200" ]; then
        echo "Radarr registered with Prowlarr successfully (HTTP $HTTP_CODE)"
      else
        echo "Failed to register Radarr (HTTP $HTTP_CODE)"
        echo "Response: $BODY"
        exit 1
      fi
    '';
  };

  systemd.paths.radarr-config-watcher = {
    description = "Watch Radarr config for changes";
    wantedBy = ["multi-user.target"];
    pathConfig = {
      PathChanged = "/var/lib/radarr/config.xml";
    };
  };

  systemd.services.radarr-config-watcher = {
    description = "Trigger Radarr-Prowlarr sync on config change";
    serviceConfig.Type = "oneshot";
    script = ''
      echo "Radarr config changed, triggering sync..."
      ${pkgs.systemd}/bin/systemctl restart --no-block radarr-prowlarr-sync.service
    '';
  };

  systemd.services.radarr = {
    requires = ["mnt-external.mount"];
    after = ["mnt-external.mount"];
    serviceConfig = {
      SupplementaryGroups = ["external"];
      # Let Bazarr (also in media) create subtitles in new movie folders.
      UMask = lib.mkForce "0002";
    };
  };

  users.users.pcasaretto.extraGroups = ["media"];
  users.users.radarr.extraGroups = ["external"];

  # Register in service registry
  services.cyberspace.registeredServices.radarr = {
    name = "Radarr";
    description = "Movie collection manager with automatic downloads";
    url = "https://radarr.${domain}";
    icon = "🎬";
    enabled = true;
    port = ports.media.radarr;
    tags = ["media" "automation" "movies"];
  };

  # Configure Caddy reverse proxy
  services.caddy.virtualHosts."radarr.${domain}" = {
    extraConfig = ''
      ${config.services.cyberspace.tlsConfig}
      reverse_proxy http://127.0.0.1:${toString ports.media.radarr}
    '';
  };

  # Configure Telegram notifications via API
  systemd.services.radarr-telegram-setup = {
    description = "Configure Radarr Telegram notifications";
    after = ["radarr.service"];
    wantedBy = ["multi-user.target"];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      User = "radarr";
    };
    script = ''
      until [ -f /var/lib/radarr/config.xml ]; do
        sleep 1
      done
      sleep 3

      API_KEY=$(cat ${config.sops.secrets.radarr-api-key.path})
      BOT_TOKEN=$(cat ${config.sops.secrets.telegram-token.path})
      CHAT_ID=$(cat ${config.sops.secrets.clawdbot-telegram-chat-id.path})

      if [ -z "$API_KEY" ] || [ -z "$BOT_TOKEN" ] || [ -z "$CHAT_ID" ]; then
        echo "Failed to get required secrets"
        exit 1
      fi

      # Wait for Radarr API to be ready
      until ${pkgs.curl}/bin/curl -sf http://127.0.0.1:${toString ports.media.radarr}/api/v3/system/status -H "X-Api-Key: $API_KEY" > /dev/null; do
        sleep 2
      done

      # Check if Telegram notification already exists
      if ${pkgs.curl}/bin/curl -sf http://127.0.0.1:${toString ports.media.radarr}/api/v3/notification -H "X-Api-Key: $API_KEY" | ${pkgs.jq}/bin/jq -e '.[] | select(.name == "Telegram")' > /dev/null 2>&1; then
        echo "Telegram notification already configured"
        exit 0
      fi

      echo "Configuring Telegram notification for Radarr..."

      PAYLOAD=$(${pkgs.curl}/bin/curl -sf "http://127.0.0.1:${toString ports.media.radarr}/api/v3/notification/schema" -H "X-Api-Key: $API_KEY" | \
        ${pkgs.jq}/bin/jq --arg token "$BOT_TOKEN" --arg chatid "$CHAT_ID" '
          .[] | select(.implementation == "Telegram") |
          .name = "Telegram" |
          .onGrab = true |
          .onDownload = true |
          .onUpgrade = true |
          .onMovieAdded = true |
          .onHealthIssue = true |
          .onHealthRestored = true |
          .onApplicationUpdate = true |
          .includeHealthWarnings = true |
          (.fields[] | select(.name == "botToken").value) = $token |
          (.fields[] | select(.name == "chatId").value) = $chatid |
          (.fields[] | select(.name == "sendSilently").value) = false |
          (.fields[] | select(.name == "includeAppNameInTitle").value) = true
        ')

      ${pkgs.curl}/bin/curl -sf -X POST http://127.0.0.1:${toString ports.media.radarr}/api/v3/notification \
        -H "Content-Type: application/json" \
        -H "X-Api-Key: $API_KEY" \
        -d "$PAYLOAD" && echo "Telegram notification configured successfully" || echo "Failed to configure Telegram notification"
    '';
  };
}
