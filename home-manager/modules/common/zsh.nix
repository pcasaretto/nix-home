{
  config,
  lib,
  pkgs,
  ...
}: let
  fdCommand = "fd --type f --strip-cwd-prefix";
  # Downstream flakes may still consume these modules with Home Manager
  # 25.11; `fileWidget.command` only exists from 26.05 on.
  isNewHomeManager = lib.versionAtLeast config.home.version.release "26.05";
  customZshStuff =
    builtins.concatStringsSep "\n"
    (map builtins.readFile [
      ./zsh/functions/git-utils.zsh
      ./zsh/functions/e.zsh
      ./zsh/functions/dev.zsh
      ./zsh/correction.zsh
      ./zsh/completion.zsh
      ./zsh/history.zsh
      ./zsh/vi-mode.zsh
    ]);
in {
  programs.zsh = {
    dotDir = "${config.xdg.configHome}/zsh";
    autocd = true;
    defaultKeymap = "viins";
    enable = true;
    enableCompletion = true;
    shellAliases = {
      l = "eza -lAh";
      gst = "git status";
    };

    initContent = customZshStuff;

    plugins = with pkgs; [
      {
        name = "zsh-syntax-highlighting";
        src = fetchFromGitHub {
          owner = "zsh-users";
          repo = "zsh-syntax-highlighting";
          rev = "0.8.0";
          sha256 = "0zmq66dzasmr5pwribyh4kbkk23jxbpdw4rjxx0i7dx8jjp2lzl4";
        };
        file = "zsh-syntax-highlighting.zsh";
      }
      {
        name = "zsh-autopair";
        src = fetchFromGitHub {
          owner = "hlissner";
          repo = "zsh-autopair";
          rev = "34a8bca0c18fcf3ab1561caef9790abffc1d3d49";
          sha256 = "1h0vm2dgrmb8i2pvsgis3lshc5b0ad846836m62y8h3rdb3zmpy1";
        };
        file = "autopair.zsh";
      }
    ];
  };

  programs.fzf =
    {
      enable = true;
      defaultCommand = fdCommand;
      enableZshIntegration = true;
    }
    // lib.optionalAttrs isNewHomeManager {
      fileWidget.command = fdCommand;
    }
    // lib.optionalAttrs (!isNewHomeManager) {
      fileWidgetCommand = fdCommand;
    };
}
