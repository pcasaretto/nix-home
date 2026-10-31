{ config, inputs, pkgs, ... }:
{
  services.tailscale = {
    enable = true;
    # Until nixpkgs includes 1.104.4, use the upstream package with the
    # source and vendor hashes from NixOS/nixpkgs#579890.
    package = inputs.nixpkgs-tailscale.legacyPackages.${pkgs.stdenv.hostPlatform.system}.tailscale.overrideAttrs (old: rec {
      version = "1.104.4";
      src = pkgs.fetchFromGitHub {
        owner = "tailscale";
        repo = "tailscale";
        tag = "v${version}";
        hash = "sha256-sJh3oXFarS1s+flMfm4ZAE+0ZSwp8F3Rib76+qBFVIw=";
      };
      vendorHash = "sha256-RvaouD88naVNOPJBVcqMaAn+ovjXI4g83ShCdRiR5/Q=";
      ldflags = [
        "-w"
        "-s"
        "-X tailscale.com/version.longStamp=${version}"
        "-X tailscale.com/version.shortStamp=${version}"
      ];
    });
    # Use a preauthorized key from sops
    authKeyFile = config.sops.secrets.tailscale_authkey.path;
    useRoutingFeatures = "server"; # for subnet routers/exit nodes
    permitCertUid = "caddy"; # Allow Caddy to fetch Tailscale TLS certs for Funnel
  };
}
