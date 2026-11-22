{ config, lib, pkgs, ... }:
let
  cfg = config.services.cyberspace.budget;
  inherit (config.services.cyberspace) domain;
  privatePeerFilter = lib.optionalString cfg.keylessPreview.enable ''
    @notPrivate {
      not remote_ip 127.0.0.0/8 ::1/128 192.168.4.0/22 fdc2:44:d5fe:1::/64 100.64.0.0/10 fd7a:115c:a1e0::/48
    }
    handle @notPrivate {
      respond 403
    }
  '';
  proxy = if cfg.keylessPreview.enable then ''
    reverse_proxy 127.0.0.1:${toString config.services.cyberspace.ports.apps.budget} {
      header_up Authorization "Bearer {env.API_TOKEN}"
    }
  '' else ''
    reverse_proxy 127.0.0.1:${toString config.services.cyberspace.ports.apps.budget}
  '';
in {
  config = lib.mkIf cfg.enable {
    systemd.services.caddy.serviceConfig.EnvironmentFile = lib.mkIf cfg.keylessPreview.enable cfg.environmentFile;
    services.caddy.virtualHosts."budget.${domain}".extraConfig = ''
      ${config.services.cyberspace.tlsConfig}
      ${privatePeerFilter}
      root * ${pkgs.cyberspace-budget}/share/cyberspace-budget/web
      encode zstd gzip
      header {
        Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
        Permissions-Policy "camera=(), microphone=(), geolocation=()"
        X-Content-Type-Options "nosniff"
        Referrer-Policy "no-referrer"
        X-Frame-Options "DENY"
        -Server
      }
      @api path /api/*
      handle @api {
        header Cache-Control "no-store"
        ${proxy}
      }
      @fingerprinted path /assets/*
      header @fingerprinted Cache-Control "public, max-age=31536000, immutable"
      @revalidate path / /index.html /sw.js /manifest.webmanifest
      header @revalidate Cache-Control "no-cache"
      @static path /assets/* /icons/* /sw.js /manifest.webmanifest /favicon.ico
      handle @static {
        file_server
      }
      handle {
        try_files {path} /index.html
        file_server
      }
    '';
  };
}
