{
  pkgs,
  inputs,
  ...
}: let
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
  # Import all modular configuration files
  imports = [
    ./envs.nix
    ./input.nix
    ./outputs.nix
    ./layout.nix
    ./binds.nix
    ./startup.nix
    ./window-rules.nix
  ];

  # Hyprland window manager configuration
  wayland.windowManager.hyprland = {
    enable = true;
    configType = "lua";
    package = fixedHyprland;
    # Same pinned portal source as Hyprland, linked to the patched host Qt/Brotli.
    portalPackage = pkgs.xdg-desktop-portal-hyprland.overrideAttrs (_: {
      version = "1.4.0+date=2026-07-18_08d99f7";
      src = inputs.hyprland.inputs.xdph;
    });
  };

  # Polkit authentication agent
  services.hyprpolkitagent.enable = true;

  # Waybar status bar
  programs.waybar.enable = true;
  catppuccin.waybar.enable = true;

  # Mako notification daemon
  services.mako = {
    enable = true;
    settings = {
      default-timeout = 5000;
    };
  };
  catppuccin.mako.enable = true;

  # Cursor themes for Hyprland
  home.packages = with pkgs; [
    bibata-cursors
    capitaine-cursors
    graphite-cursors
    numix-cursor-theme

    # Screenshot tools
    grim
    slurp

    # App launcher
    fuzzel
  ];
}
