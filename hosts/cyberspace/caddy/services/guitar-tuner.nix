{ config, pkgs, ... }:
let
  inherit (config.services.cyberspace) domain;
in {
  services.cyberspace.registeredServices.guitar-tuner = {
    name = "Overtone";
    description = "Private, GPU-assisted guitar tuner";
    url = "https://tuner.${domain}";
    icon = "🎸";
    enabled = true;
    tags = [ "tools" "music" ];
  };

  services.caddy.virtualHosts."tuner.${domain}".extraConfig = ''
    ${config.services.cyberspace.tlsConfig}
    root * ${pkgs.guitar-tuner}
    encode zstd gzip
    header {
      Content-Security-Policy "default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
      Permissions-Policy "microphone=(self), camera=()"
      X-Content-Type-Options "nosniff"
      Referrer-Policy "no-referrer"
      Cache-Control "no-cache"
    }
    @assets path /assets/*
    header @assets Cache-Control "public, max-age=31536000, immutable"
    # This SPA has no path routes: missing modules must remain real 404s.
    file_server
  '';
}
