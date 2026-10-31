{
  config,
  inputs,
  lib,
  ...
}: {
  # Use SSH host keys for age encryption (automatically generated when openssh is enabled)
  sops.age.sshKeyPaths =
    lib.filter
    (path: lib.hasSuffix "ssh_host_ed25519_key" path)
    (builtins.map (key: key.path) config.services.openssh.hostKeys);

  # Define secrets
  sops.secrets.tailscale_authkey = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
  };

  sops.secrets.grafana-admin-password = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    owner = "grafana";
    group = "grafana";
  };

  # Preserve Grafana's existing encryption key across the 26.05 upgrade.
  sops.secrets.grafana-secret-key = {
    sopsFile = ./secrets/grafana-secret-key.yaml;
    owner = "grafana";
    group = "grafana";
    mode = "0400";
  };

  sops.secrets.pcasaretto-password-hash = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    neededForUsers = true;
  };

  # Media service API keys for *arr services and exporters
  sops.secrets.sonarr-api-key = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    owner = "sonarr";
    group = "media";
    mode = "0440";
  };

  sops.secrets.radarr-api-key = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    owner = "radarr";
    group = "media";
    mode = "0440";
  };

  sops.secrets.prowlarr-api-key = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    owner = "prowlarr";
    group = "media";
    mode = "0440";
  };

  sops.secrets.jellyfin-admin-username = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    owner = "jellyfin";
    group = "jellyfin";
    mode = "0400";
  };

  sops.secrets.jellyfin-admin-password = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    owner = "jellyfin";
    group = "jellyfin";
    mode = "0400";
  };

  # Cloudflare API token for Caddy DNS-01 challenge (Let's Encrypt wildcard certs)
  sops.secrets.cloudflare-api-token = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    owner = "caddy";
    group = "caddy";
    mode = "0400";
  };

  # Telegram bot token for the notifications bot (*arr services)
  # YAML key: clawdbot-telegram-token
  sops.secrets.clawdbot-telegram-token = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    owner = "clawdbot";
    group = "clawdbot";
    mode = "0400";
  };

  # Telegram bot token for the AI assistant bot (clawdbot Pi agent)
  # YAML key: clawdbot-ai-telegram-token  ← add this new key to mysecrets/secrets/cyberspace.yaml
  sops.secrets.clawdbot-ai-telegram-token = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    owner = "clawdbot";
    group = "clawdbot";
    mode = "0400";
  };

  # Anthropic API key for clawdbot Pi agent
  sops.secrets.clawdbot-anthropic-key = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    owner = "clawdbot";
    group = "clawdbot";
    mode = "0400";
  };

  # Hermes reuses clawdbot's Telegram bot and Anthropic credentials. Render
  # them as an env file because Hermes expects KEY=value entries.
  sops.templates.hermes-env = {
    owner = "pcasaretto";
    group = "users";
    mode = "0400";
    content = ''
      TELEGRAM_BOT_TOKEN=${config.sops.placeholder.clawdbot-ai-telegram-token}
      ANTHROPIC_API_KEY=${config.sops.placeholder.clawdbot-anthropic-key}
    '';
  };

  # Telegram bot token readable by *arr services (same as clawdbot-telegram-token)
  sops.secrets.telegram-token = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    key = "clawdbot-telegram-token";
    group = "media";
    mode = "0440";
  };

  # Telegram chat ID for *arr services
  sops.secrets.clawdbot-telegram-chat-id = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    group = "media";
    mode = "0440";
  };

  # Home Assistant Long-Lived Access Token for Prometheus scraping
  # Generate from Home Assistant UI: Profile -> Security -> Long-Lived Access Tokens
  # Only enabled when services.cyberspace.homeAssistant.enableMetrics = true
  sops.secrets.home-assistant-token = lib.mkIf config.services.cyberspace.homeAssistant.enableMetrics {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    owner = "prometheus";
    group = "prometheus";
    mode = "0400";
  };

  # Home Assistant MCP Server token and OpenAI Secure MCP Tunnel credentials
  sops.secrets.home-assistant-mcp-token = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    mode = "0400";
  };

  sops.secrets.openai-mcp-tunnel-api-key = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    mode = "0400";
  };

  sops.secrets.openai-mcp-tunnel-id = {
    sopsFile = "${inputs.mysecrets}/secrets/cyberspace.yaml";
    mode = "0400";
  };
}
