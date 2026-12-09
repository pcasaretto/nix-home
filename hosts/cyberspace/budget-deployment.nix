{ ... }: {
  # Private preview explicitly authorized by Paulo. The credential remains
  # outside the Nix store and is read by systemd before service sandboxing.
  services.cyberspace.budget = {
    enable = true;
    keylessPreview.enable = true;
    keylessPreview.releaseUser = "pcasaretto";
    environmentFile = "/var/lib/cyberspace-budget-secrets/api.env";
  };
}
