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
  # Downstream flakes may still consume these modules with Home Manager
  # 25.11; `context` and `skills` only exist from 26.05 on.
  isNewHomeManager = lib.versionAtLeast config.home.version.release "26.05";
in {
  programs.claude-code =
    {
      enable = true;
      package = null; # Managed externally (not via nix)
      commandsDir = ./commands;
      agentsDir = ./agents;
    }
    # Home Manager 26.05+ replaced `skillsDir` with `skills` and added
    # `context`; 25.11 still only has the older options. Omit the ones a
    # version does not define instead of guarding them with `mkIf`.
    // lib.optionalAttrs isNewHomeManager {
      context = ./memory-personal.md;
      skills = commonSkills;
    }
    // lib.optionalAttrs (!isNewHomeManager) {
      memory.source = ./memory-personal.md;
      skillsDir = combinedSkillsDir;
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
