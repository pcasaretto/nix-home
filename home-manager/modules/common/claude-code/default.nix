# Base Claude Code configuration - personal preferences and generic tools
{
  config,
  lib,
  pkgs,
  ...
}: let
  cc-safety-net = pkgs.callPackage ../../../../pkgs/cc-safety-net {};

  commonSkillsDir = ../skills;
  safetyNetSkillNames = ["set-custom-rules" "verify-custom-rules"];
  safetyNetSkills = lib.genAttrs safetyNetSkillNames (name: "${cc-safety-net}/share/cc-safety-net/skills/${name}");
  commonSkills =
    (lib.genAttrs
      (builtins.attrNames (builtins.readDir commonSkillsDir))
      (name: commonSkillsDir + "/${name}"))
    // safetyNetSkills;
  combinedSkillsDir = pkgs.linkFarm "claude-skills" (
    lib.mapAttrsToList (name: path: {inherit name path;}) commonSkills
  );

  # Settings we want to control via nix (merged with existing settings.json)
  nixSettings = {
    model = "opus";
    alwaysThinkingEnabled = true;
    includeCoAuthoredBy = false;
    permissions.deny = ["Bash(git rebase)"];
    env = {
      CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS = "1";
    };
    # Disable the plugin since we manage it via nix
    enabledPlugins."safety-net@cc-marketplace" = false;
    hooks = {
      PreToolUse = [
        {
          matcher = "Bash";
          hooks = [
            {
              type = "command";
              command = "${cc-safety-net}/bin/cc-safety-net --claude-code";
            }
          ];
        }
      ];
    };
  };
  nixSettingsFile = pkgs.writeText "claude-settings-nix.json" (builtins.toJSON nixSettings);
in {
  programs.claude-code = {
    enable = true;
    package = null; # Managed externally (not via nix)

    context = lib.mkIf pkgs.stdenv.hostPlatform.isLinux ./memory-personal.md;
    memory.source = lib.mkIf pkgs.stdenv.hostPlatform.isDarwin ./memory-personal.md;

    commandsDir = ./commands;
    # Home Manager 26.05 uses `skills` instead of the older `skillsDir`;
    # keep the 25.11 macOS configuration on its existing option.
    skills = lib.mkIf pkgs.stdenv.hostPlatform.isLinux commonSkills;
    skillsDir = lib.mkIf pkgs.stdenv.hostPlatform.isDarwin combinedSkillsDir;
    agentsDir = ./agents;
  };

  # Merge nix settings into existing settings.json (preserves Shopify auth config)
  home.activation.mergeClaudeSettings = lib.hm.dag.entryAfter ["writeBoundary"] ''
    if [ -f ~/.claude/settings.json ]; then
      ${pkgs.jq}/bin/jq -s '.[0] * .[1]' \
        ~/.claude/settings.json \
        ${nixSettingsFile} \
        > ~/.claude/settings.json.tmp && mv ~/.claude/settings.json.tmp ~/.claude/settings.json
    else
      cp ${nixSettingsFile} ~/.claude/settings.json
    fi
  '';
}
