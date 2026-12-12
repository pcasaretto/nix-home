{lib, pkgs, ...}: {
  imports = [
  ];

  # NixOS already handles these CA distrust changes in its bundle and module.
  # Keep the explicit blocklist on macOS.
  security.pki.caCertificateBlacklist = lib.optionals pkgs.stdenv.hostPlatform.isDarwin [
    "Comodo AAA Services root"
    "emSign ECC Root CA - G3"
  ];
}
