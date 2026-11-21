{
	inputs,
		pkgs,
		...
}: let
  # Retain the pinned compositor while replacing its nested libjxl/Brotli
  # edge with the host's fixed Brotli. No unrelated flake input is changed.
  system = pkgs.stdenv.hostPlatform.system;
  libjxl = inputs.hyprland.inputs.nixpkgs.legacyPackages.${system}.libjxl.override {
    brotli = pkgs.brotli;
  };
  hyprgraphics = inputs.hyprland.inputs.hyprgraphics.packages.${system}.default.override {
    inherit libjxl;
  };
  fixedHyprland = inputs.hyprland.packages.${system}.hyprland.override {
    inherit hyprgraphics;
  };
in {
	programs.hyprland = {
		enable = true;
		withUWSM = true;  # Proper systemd integration
# set the flake package
		package = fixedHyprland;
		# Keep the portal source paired with the pinned Hyprland flake, but build
		# against 26.05 Qt/Brotli 1.2.1 instead of its older nested nixpkgs.
		portalPackage = pkgs.xdg-desktop-portal-hyprland.overrideAttrs (_: {
			version = "1.4.0+date=2026-07-18_08d99f7";
			src = inputs.hyprland.inputs.xdph;
		});
	};
    hardware.graphics = {
      package = pkgs.unstable.mesa;
    };

    programs = {
      xwayland.enable = true;
      dconf.enable = true;
    };

    services.greetd = {
      enable = true;
      settings = {
        default_session = {
          command = "${pkgs.tuigreet}/bin/tuigreet --cmd 'uwsm start hyprland-uwsm.desktop'";
          user = "greeter";
        };
      };
    };

    services = {
      dbus.enable = true;
      gnome.gnome-keyring.enable = true;
      power-profiles-daemon.enable = true;
      pipewire = {
        enable = true;
        alsa.enable = true;
        # Note: alsa.support32Bit doesn't work on ARM64
        pulse.enable = true;
        extraConfig.pipewire."92-low-latency" = {
          "context.properties" = {
            "default.clock.allowed-rates" = [ 48000 ];
            "default.clock.quantum" = 2048;
            "default.clock.min-quantum" = 1024;
          };
        };
      };
    };

    # PAM configuration for hyprlock
    security.pam.services.hyprlock = {
      text = ''
        auth sufficient pam_fprintd.so
        auth include login
      '';
    };
}
