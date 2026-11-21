{pkgs, inputs, ...}: {
  # You can import other home-manager modules here
  imports = [
    # If you want to use modules your own flake exports (from modules/home-manager):
    # outputs.homeManagerModules.example

    # Or modules exported from other flakes (such as nix-colors):
    # inputs.nix-colors.homeManagerModules.default

    # You can also split up your configuration and import pieces of it here:
    # ./nvim.nix
    ../../../home-manager/modules/common
    ../../../home-manager/linux
    ../../../home-manager/modules/common/doom.nix
  ];

  # The NixOS module owns the gateway and state. Keep the Home Manager module
  # pointed at the same HERMES_HOME so its interactive CLI shares that state.
  services.hermes-agent = {
    hermesHome = "/var/lib/hermes/.hermes";
    package = inputs.hermes-agent.packages.${pkgs.stdenv.hostPlatform.system}.default.override {
      git = pkgs.git;
    };
  };

  home = {
    stateVersion = "23.05";
    sessionVariables = {};
    packages = with pkgs; [
      # Wayland utilities
      fuzzel # App launcher
      wl-clipboard # Clipboard utilities
      grim # Screenshot utility
      slurp # Region selector
      swayidle # Idle management
      swaylock # Screen locker

      # Applications
      omp # Oh My Pi, via the additions overlay
      chromium # Web browser (ARM-compatible)

      # Additional useful tools
      networkmanagerapplet # Network management
      brightnessctl # Brightness control
      playerctl # Media player control
    ];
  };

  # Disabled due to home-manager/nixpkgs version mismatch
  # catppuccin.nvim.enable = true;
  # programs.neovim = {
  #   enable = true;
  #   viAlias = true;
  #   vimAlias = true;
  #   vimdiffAlias = true;
  #   plugins = with pkgs.vimPlugins; [
  #     nvim-lspconfig
  #     nvim-treesitter
  #     plenary-nvim
  #     mini-nvim
  #   ];
  #   extraConfig = ''
  #     set clipboard=unnamedplus
  #   '';
  # };
}
