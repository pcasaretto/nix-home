{ config, pkgs, ... }:
let
  inherit (config.services.cyberspace) domain;
in {
  services.cyberspace.registeredServices.razer-control = {
    name = "Razer Control";
    description = "Browser-based DeathAdder DPI and polling configuration";
    url = "https://razer.${domain}";
    icon = "🖱️";
    enabled = true;
    tags = [ "tools" "hardware" ];
  };

  services.caddy.virtualHosts."razer.${domain}".extraConfig = ''
    ${config.services.cyberspace.tlsConfig}
    root * ${pkgs.razer-control}
    encode zstd gzip
    header {
      Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
      Permissions-Policy "hid=(self)"
      X-Content-Type-Options "nosniff"
      Referrer-Policy "no-referrer"
      Cache-Control "no-cache"
    }
    file_server
  '';
}
