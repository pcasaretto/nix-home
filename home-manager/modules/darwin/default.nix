# macOS-only settings. base-user imports this module on every platform, so
# the config applies only on Darwin.
{
  lib,
  config,
  pkgs,
  ...
}: {
  config = lib.mkIf pkgs.stdenv.hostPlatform.isDarwin {
    targets.darwin.copyApps.enable = false;
    targets.darwin.linkApps.enable = true;
    home.activation.syncAppTrampolines = let
      appUtil = pkgs.callPackage ../../../pkgs/mac-app-util {};
      source = lib.escapeShellArg config.targets.darwin.linkApps.directory;
    in
      lib.hm.dag.entryAfter ["linkGeneration"] ''
        run ${lib.getExe appUtil} sync-trampolines \
          "$HOME"/${source} "$HOME/Applications/Home Manager Trampolines" \
          ${lib.getExe pkgs.dockutil}
      '';

    services.macos-remap-keys = {
      enable = true;
      keyboard.Capslock = "Control";
    };

    targets.darwin.defaults = {
      # Finder preferences
      "com.apple.finder" = {
        FXPreferredViewStyle = "Nlsv";
        AppleShowAllFiles = true;
        AppleShowAllExtensions = true;
      };
      NSGlobalDomain = {
        # do not use press and hold for special characters
        ApplePressAndHoldEnabled = false;
        KeyRepeat = 2;
        InitialKeyRepeat = 15;
      };

      "com.apple.AppleMultitouchTrackpad" = {
        Clicking = true;
        TrackpadThreeFingerDrag = true;
      };

      "com.apple.dock" = {
        autohide = true;
        show-recents = false;
      };
    };
  };
}
