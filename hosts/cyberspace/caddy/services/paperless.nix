{
  config,
  pkgs,
  ...
}: let
  inherit (config.services.cyberspace) domain ports;
  paperlessDomain = "paperless.${domain}";
  paperlessDataDir = "/var/lib/paperless";
  paperlessMediaDir = "/mnt/external/paperless/media";
  paperlessConsumptionDir = "${paperlessDataDir}/consume";
  adminInitScript = pkgs.writeText "paperless-admin-init.py" ''
    from django.contrib.auth import get_user_model

    User = get_user_model()
    user, created = User.objects.get_or_create(username="admin")

    changed = created
    if not user.is_staff:
        user.is_staff = True
        changed = True
    if not user.is_superuser:
        user.is_superuser = True
        changed = True
    if created:
        user.set_unusable_password()

    if changed:
        user.save()
  '';
in {
  services.paperless = {
    enable = true;
    address = "127.0.0.1";
    port = ports.apps.paperless;
    domain = paperlessDomain;
    dataDir = paperlessDataDir;
    mediaDir = paperlessMediaDir;
    consumptionDir = paperlessConsumptionDir;

    # Keep the base install lightweight. Tika/Gotenberg can be enabled later
    # if Office document conversion is needed.
    configureTika = false;

    settings = {
      # Authentication is intentionally bypassed for clients that can reach
      # Paperless through Tailscale or the local LAN.
      PAPERLESS_AUTO_LOGIN_USERNAME = "admin";
      PAPERLESS_OCR_LANGUAGE = "por+eng";
      PAPERLESS_OCR_USER_ARGS = {
        optimize = 1;
        pdfa_image_compression = "lossless";
      };
    };
  };

  # Keep ingestion local so inotify works reliably; the live database and
  # consumption queue remain on Cyberspace while document media uses the NAS.
  users.users.pcasaretto.extraGroups = ["paperless"];
  systemd.tmpfiles.settings."20-paperless-cyberspace" = {
    "${paperlessConsumptionDir}".d = {
      mode = "2770";
      user = "paperless";
      group = "paperless";
    };
  };

  # The 26.11 checksum migration reads every document from the NAS; the
  # default 90s start timeout kills it and the restart loop never finishes.
  systemd.services.paperless-scheduler.serviceConfig.TimeoutStartSec = "30min";

  # Auto-login still requires the target Django user to exist. Create it after
  # Paperless has migrated its database and before the web interface starts.
  systemd.services.paperless-admin-init = {
    description = "Create the Paperless auto-login administrator";
    wants = ["paperless-scheduler.service"];
    after = ["paperless-scheduler.service"];
    before = ["paperless-web.service"];
    wantedBy = ["multi-user.target"];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      User = config.services.paperless.user;
    };
    script = ''
      ${config.services.paperless.manage}/bin/paperless-manage shell < ${adminInitScript}
    '';
  };

  systemd.services.paperless-web = {
    wants = ["paperless-admin-init.service"];
    after = ["paperless-admin-init.service"];
  };

  services.cyberspace.registeredServices.paperless = {
    name = "Paperless-ngx";
    description = "Document management, OCR, and full-text search";
    url = "https://${paperlessDomain}";
    icon = "📄";
    enabled = true;
    port = ports.apps.paperless;
    tags = ["documents" "productivity" "ocr"];
  };

  services.caddy.virtualHosts.${paperlessDomain} = {
    extraConfig = ''
      ${config.services.cyberspace.tlsConfig}
      reverse_proxy http://127.0.0.1:${toString ports.apps.paperless}
    '';
  };
}
