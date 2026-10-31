{lib, pkgs, ...}: {
  imports = [
  ];

  # The 26.05 NixOS CA bundle already removes the emSign roots and its module
  # blocks the Sectigo cross-sign. Keep the explicit blocklist only on macOS,
  # whose nixpkgs input is independently pinned to 25.11.
  security.pki.caCertificateBlacklist = lib.optionals pkgs.stdenv.hostPlatform.isDarwin [
    "Comodo AAA Services root"
    "emSign ECC Root CA - G3"
  ];
}
