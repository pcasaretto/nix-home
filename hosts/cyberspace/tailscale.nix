{ config, inputs, pkgs, ... }:
{
  services.tailscale = {
    enable = true;
    # The 26.05 package now carries the fixed 1.104.4 release and links
    # against Brotli 1.2.1; avoid the older isolated nixpkgs package set.
    package = pkgs.tailscale;
    # Use a preauthorized key from sops
    authKeyFile = config.sops.secrets.tailscale_authkey.path;
    useRoutingFeatures = "server"; # for subnet routers/exit nodes
    permitCertUid = "caddy"; # Allow Caddy to fetch Tailscale TLS certs for Funnel
  };
}
