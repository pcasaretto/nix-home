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

  # Keep the Tern tailnet server declarative and pass it the Nix-managed access
  # policy. The downloaded closed-beta binary remains installed by Tern.
  systemd.user.services.tern-tailnet = {
    Unit = {
      Description = "Tern remote terminal on the Cyberspace tailnet";
      StartLimitIntervalSec = 0;
    };
    Service = {
      ExecStartPre = [
        # Tern re-execs itself to start the session daemon, so /proc/self/exe
        # must be Tern, not ld.so. Repatch only when the installed ELF needs it.
        (pkgs.writeShellScript "prepare-tern-tailnet" ''
          set -eu
          bin="$HOME/.local/libexec/tern-tailnet"
          elf=${pkgs.patchelf}/bin/patchelf
          loader=${pkgs.stdenv.cc.bintools.dynamicLinker}
          libs=${pkgs.stdenv.cc.cc.lib}/lib
          if [ "$("$elf" --print-interpreter "$bin")" = "$loader" ] &&
             [ "$("$elf" --print-rpath "$bin")" = "$libs" ]; then
            exit 0
          fi
          tmp=$(${pkgs.coreutils}/bin/mktemp "$bin.XXXXXX")
          trap '${pkgs.coreutils}/bin/rm -f "$tmp"' EXIT
          ${pkgs.coreutils}/bin/cp --preserve=mode "$bin" "$tmp"
          "$elf" --set-interpreter "$loader" --set-rpath "$libs" "$tmp"
          ${pkgs.coreutils}/bin/mv -T "$tmp" "$bin"
        '')
        "/bin/sh -ec '{ cat /etc/ssh/authorized_keys.d/pcasaretto; echo; cat %h/.local/state/tern-tailnet/tern-client.pub; } > %h/.local/state/tern-tailnet/authorized_keys'"
      ];
      ExecStart = "%h/.local/libexec/tern-tailnet remote serve --user --listen 100.80.157.34:8376 --state-dir %h/.local/state/tern-tailnet --authorized-keys %h/.local/state/tern-tailnet/authorized_keys --relay none --access /etc/tern/access.toml";
      Restart = "on-failure";
      RestartSec = 10;
      UMask = "0077";
    };
    # This unit already has a user-owned default.target.wants symlink. Keep it
    # enabled rather than having Home Manager collide with that existing link.
  };

  # Retire the old manually-installed drop-in; its old ExecStart omitted
  # --access and would otherwise override the Nix-managed unit.
  home.file.".config/systemd/user/tern-tailnet.service.d/client-key.conf".text = ''
    # Managed by Home Manager; ExecStartPre is in the unit.
  '';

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
