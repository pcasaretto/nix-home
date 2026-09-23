#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
nix eval --json .#nixosConfigurations.cyberspace.config --apply 'c: builtins.map (name: c.systemd.services.${name}.serviceConfig.UMask or "0022") ["radarr" "sonarr" "bazarr"]' | jq -e 'all(. == "0002")'
