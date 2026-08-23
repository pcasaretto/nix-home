_: {
  services.openssh = {
    enable = true;
    openFirewall = false;
    settings = {
      PasswordAuthentication = false;
      KbdInteractiveAuthentication = false;
      PermitRootLogin = "no";
      AllowUsers = ["pcasaretto"];
    };
  };

  # Keep a LAN fallback for recovery while avoiding exposure on container and
  # other future interfaces.
  networking.firewall.interfaces.tailscale0.allowedTCPPorts = [22];
  networking.firewall.interfaces.wlan0.allowedTCPPorts = [22];
}
