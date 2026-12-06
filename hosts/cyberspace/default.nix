# This is your system's configuration file.
# Use this to configure your system environment (it replaces /etc/nixos/configuration.nix)
{
  inputs,
  outputs,
  lib,
  config,
  pkgs,
  ...
}: {
  # You can import other NixOS modules here
  imports = [
    # If you want to use modules your own flake exports (from modules/nixos):
    # outputs.nixosModules.example

    # Or modules from other flakes (such as nixos-hardware):
    # inputs.hardware.nixosModules.common-cpu-amd
    # inputs.hardware.nixosModules.common-ssd

    # You can also split up your configuration and import pieces of it here:
    # ./users.nix

    # Import your generated (nixos-generate-config) hardware configuration
    # ./hardware-configuration.nix

    # `home-manager` module
    inputs.home-manager-nixos.nixosModules.home-manager

    # sops-nix for secrets management
    inputs.sops-nix.nixosModules.sops

    inputs.nixos-apple-silicon.nixosModules.apple-silicon-support
    inputs.rex.nixosModules.default

    # Centralized port allocation
    ./ports.nix

    # Service registry for dashboard
    ./service-registry.nix

    # ./apple-silicon-support
    ./hardware-configuration.nix
    ./mosh.nix
    ./networking.nix
    ./openssh.nix
    ./sops.nix
    ./tailscale.nix
    ./tailscale-funnel.nix
    ./hyprland.nix
    # Caddy replaces nginx - auto-manages Tailscale TLS certs
    ./caddy
    ./metrics
    ./clawdbot.nix
    ./external-drive.nix
    ./ha-mcp.nix
    ./nomad.nix
    ./budget.nix
    ./budget-deployment.nix
    # No longer needed - Caddy handles TLS certs automatically:
    # ./tailscale-certs.nix
  ];

  services.rex = {
    enable = true;
    user = "pcasaretto";
    group = "users";
    package = inputs.rex.packages.${pkgs.stdenv.hostPlatform.system}.rex;
    extraListen = [
      "tailnet://:${toString config.services.cyberspace.ports.remoteAccess.rex}"
    ];
    tailnetAllowIdentified = false;
  };

  # Migrate the state written by the earlier rex service account. systemd
  # chowns /var/lib/rex itself, but not the session state already inside it.
  systemd.tmpfiles.rules = [
    "d /var/lib/rex 0700 pcasaretto users -"
    "Z /var/lib/rex 0700 pcasaretto users -"
  ];

  networking.firewall.interfaces.tailscale0.allowedTCPPorts = [
    config.services.cyberspace.ports.remoteAccess.rex
  ];

  # hardware.asahi.peripheralFirmwareDirectory = pkgs.requireFile {
  #   name = "asahi";
  #   hashMode = "recursive";
  #   hash = "sha256-Ib4xHM1gK01mu9/ievdpASpmqnN//2W05N/a3c69t0w=";
  #   message = ''
  #     nix-store --add-fixed sha256 --recursive /boot/asahi
  #   '';
  # };

  # Use the installer-provided firmware without publishing it in this public
  # repository. The NAR hash makes the host-local input reproducible.
  hardware.asahi.peripheralFirmwareDirectory = (builtins.fetchTree {
    type = "path";
    path = "/boot/vendorfw";
    narHash = "sha256-tTQYYxEOWTYCePwohNVzJhf2rbBmRt2fJzgDfGa7tlE=";
  }).outPath;
  hardware.asahi.enable = true;
  # Optional AVD firmware is not provided by the pinned 26.05 package set.
  hardware.asahi.avd.enable = false;

  # Preserve the working Asahi boot path while updating userspace to 26.05.
  # Test a systemd-initrd migration separately before changing the boot path.
  boot.initrd.systemd.enable = false;

  # The 476 MiB ESP cannot hold kernels for GRUB's default 100 generations.
  # Keep the current generation plus two rollback entries on /boot.
  boot.loader.grub.configurationLimit = 3;

  nixpkgs = {
    # You can add overlays here
    overlays = [
      # Add overlays your own flake exports (from overlays and pkgs dir):
      outputs.overlays.additions
      outputs.overlays.modifications
      outputs.overlays.unstable-packages
      # Keep the Open WebUI Brotli decoder fixed without replacing its entire
      # Python package set.
      (final: prev: {
        open-webui = prev.open-webui.overridePythonAttrs (old: {
          dependencies = builtins.map (dep:
            if (dep.pname or null) == "brotlicffi" then
              prev.python3Packages.brotlicffi.overridePythonAttrs (_old: rec {
                version = "1.2.1.0";
                src = final.fetchPypi {
                  pname = "brotlicffi";
                  inherit version;
                  hash = "sha256-XQuJ6Vn2Q6q0xYwVwG4eh7b2YF5eiMPBwo9c4cWMTl8=";
                };
              })
            else dep
          ) old.dependencies;
        });
      })
      outputs.overlays.spellbook
      outputs.overlays.fiveetools

      # You can also add overlays exported from other flakes:
      # neovim-nightly-overlay.overlays.default

      # Or define it inline, for example:
      # (final: prev: {
      #   hi = final.hello.overrideAttrs (oldAttrs: {
      #     patches = [ ./change-hello-to-hi.patch ];
      #   });
      # })
    ];
    # Configure your nixpkgs instance
    config = {
      # Disable if you don't want unfree packages
      allowUnfree = true;
    };
  };

  home-manager = {
    backupFileExtension = "hm-backup";
    extraSpecialArgs = {
      inherit inputs outputs;
    };
    # useGlobalPkgs = true;
    useUserPackages = true;
    users = {
      # Import your home-manager configuration
      "pcasaretto" = import ./home-manager;
    };
  };

  # To make nix3 commands consistent with your flake
  nix.registry = (lib.mapAttrs (_: flake: {inherit flake;})) ((lib.filterAttrs (_: lib.isType "flake")) inputs);

  # This will additionally add your inputs to the system's legacy channels
  # Making legacy nix commands consistent as well, awesome!
  nix.nixPath = ["/etc/nix/path"];
  environment.etc =
    lib.mapAttrs'
    (name: value: {
      name = "nix/path/${name}";
      value.source = value.flake;
    })
    (lib.filterAttrs (_: value: value.flake != null) config.nix.registry)
    // {
      "tern/access.toml".text = ''
        tailscale = true

        [[allow]]
        method = "tailscale"
        identity = "pcasaretto@gmail.com"
        users = ["pcasaretto"]
      '';
    };

  environment.systemPackages = with pkgs; [
    # Core utilities
    git
    distrobox
    curl
    wget
    htop
    tree
    file
    which
    rsync
    lsof
    iotop
    sysz
    dust
    mprocs
    pv
    killall
    trash-cli

    # System tools
    vim
    nano
    pciutils
    usbutils
    bind.dnsutils
    nmap
    traceroute
    iperf3
    # Desktop-specific packages
    pavucontrol
    wireplumber
    v4l-utils
    cheese
    pipewire
    bluez
    bluez-tools
    pcsclite
    libfido2
    iw
    wirelesstools

    pkgs.unstable.claude-code
  ];

  # Deduplicate and optimize nix store
  # nix.optimise.automatic = true;
  nix.enable = true;
  nix.settings.experimental-features = ["nix-command" "flakes"];

  # Bluetooth configuration
  hardware.bluetooth = {
    enable = true;
    powerOnBoot = true;
    settings = {
      General = {
        Experimental = true;
      };
    };
  };
  services.blueman.enable = true;

  # Game controller udev rules (including Switch Pro Controller)
  services.udev.packages = [
    pkgs.gamecontroller-udev-rules
  ];

  # Prevent logind from suspending on lid close; Hyprland handles DPMS + lock instead
  services.logind.settings.Login = {
    HandleLidSwitch = "ignore";
    HandleLidSwitchDocked = "ignore";
    HandleLidSwitchExternalPower = "ignore";
  };

  # Create /etc/bashrc that loads the nix-darwin environment.
  programs.zsh.enable = true;

  users.users.pcasaretto = {
    isNormalUser = true;
    home = "/home/pcasaretto";
    extraGroups = ["wheel"];
    openssh.authorizedKeys.keys = [
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIC5IzKxcJzMplMhh+j5bcY6eAIz9PsQ0t7PpusMslJ2F pcasaretto Nix SSH Key"
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICYimq1CXY9/LWnSKMZLATWWOrvSzdT0slCis/NGnVDT Generated By Termius"
    ];
    description = "Paulo Casaretto";
    shell = pkgs.zsh;
    linger = true;
    hashedPasswordFile = config.sops.secrets.pcasaretto-password-hash.path;
  };

  time.timeZone = "America/Sao_Paulo";

  environment.enableAllTerminfo = true;

  system.stateVersion = "25.11";
}
