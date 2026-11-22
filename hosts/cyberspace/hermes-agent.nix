{
  config,
  inputs,
  lib,
  pkgs,
  ...
}: let
  hermesGitConfig = pkgs.writeText "hermes-gitconfig" ''
    [safe]
      directory = /srv/nix-home
  '';
in {
  services.hermes-agent = {
    enable = true;
    # Use host Git/Curl, which links to the fixed Brotli 1.2.1, rather than
    # the upstream Hermes flake's older toolchain.
    package = inputs.hermes-agent.packages.${pkgs.stdenv.hostPlatform.system}.default.override {
      git = pkgs.git;
    };

    # The NixOS module creates and hardens a dedicated service account.
    user = "hermes";
    group = "hermes";
    createUser = true;

    stateDir = "/var/lib/hermes";
    workingDirectory = "/srv/nix-home";

    environmentFiles = [config.sops.templates.hermes-env.path];
    environment = {
      TELEGRAM_ALLOWED_USERS = "7363474774";
      TELEGRAM_HOME_CHANNEL = "7363474774";
      TELEGRAM_HOME_CHANNEL_NAME = "Paulo Casaretto";
    };

    settings = {
      model = {
        provider = "openai-codex";
        default = "gpt-6-astra";
        base_url = "https://chatgpt.com/backend-api/codex";
      };
      # Keep orchestration on Astra; run delegated implementation work on Luna.
      delegation = {
        provider = "openai-codex";
        model = "gpt-6-luna";
      };
      terminal.backend = "local";
    };

    extraPackages = with pkgs; [
      jq
      nix
      ripgrep
    ];
  };

  # Paulo explicitly requested broad passwordless sudo for the Hermes gateway.
  # This grants the model root-equivalent authority; keep NixOS activation a
  # separate, human-approved step.
  security.sudo.extraRules = [
    {
      users = ["hermes"];
      commands = [
        {
          command = "ALL";
          options = ["NOPASSWD"];
        }
      ];
    }
  ];

  # The upstream service hardening sets NoNewPrivileges=true, which prevents
  # sudo from changing credentials even with a NOPASSWD rule. Override only
  # this barrier; the remaining systemd sandbox settings continue to apply.
  systemd.services.hermes-agent.serviceConfig.NoNewPrivileges = lib.mkForce false;

  # Hermes can edit the shared Nix repository. Paulo can use the interactive
  # CLI against the service-owned state without sharing it with clawdbot.
  users.users.hermes.extraGroups = ["nix-home"];
  users.users.pcasaretto.extraGroups = ["hermes"];

  # Nix's Git fetcher requires safe.directory in the account's global config;
  # per-command GIT_CONFIG_* variables are not treated as protected config.
  systemd.tmpfiles.rules = [
    "L+ /var/lib/hermes/.gitconfig - - - - ${hermesGitConfig}"
  ];

  # Gateway control state must not be group/other writable. Keep the shared
  # repository ACLs below separate from the private Hermes control directory.
  system.activationScripts.hermes-agent-control-permissions = lib.stringAfter ["hermes-agent-setup"] ''
    if test -d /var/lib/hermes/.hermes; then
      ${pkgs.coreutils}/bin/chmod go-w /var/lib/hermes/.hermes
    fi
  '';

  # Repair the repository's existing nogroup ownership and install a default
  # ACL so files created by either Paulo or Hermes remain writable by both.
  system.activationScripts.hermes-agent-repository-access = lib.stringAfter ["hermes-agent-setup"] ''
    if test -d /srv/nix-home; then
      # The upstream module assigns its working directory to the service user.
      # Restore the repository root owner so sudo/Nix accepts the Git checkout;
      # Hermes keeps access through the explicit ACL below.
      ${pkgs.coreutils}/bin/chown pcasaretto:nix-home /srv/nix-home
      ${pkgs.coreutils}/bin/chgrp -R nix-home /srv/nix-home
      ${pkgs.coreutils}/bin/chmod -R g+rwX /srv/nix-home
      ${pkgs.findutils}/bin/find /srv/nix-home -type d \
        -exec ${pkgs.coreutils}/bin/chmod g+s {} + \
        -exec ${pkgs.acl}/bin/setfacl -m u:pcasaretto:rwx,g:nix-home:rwx,d:u:pcasaretto:rwx,d:g:nix-home:rwx,d:m::rwx {} +
      ${pkgs.acl}/bin/setfacl -R -m u:pcasaretto:rwX,g:nix-home:rwX,m::rwX /srv/nix-home
    fi
  '';
}
