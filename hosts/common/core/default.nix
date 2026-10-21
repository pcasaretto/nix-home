{...}: {
  imports = [
  ];

  # eMudhra intermediate CA key compromise (October 2026).
  # Block both the direct emSign and Sectigo cross-signed trust paths.
  security.pki.caCertificateBlacklist = [
    "Comodo AAA Services root"
    "emSign ECC Root CA - G3"
  ];
}
