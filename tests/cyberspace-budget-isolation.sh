#!/usr/bin/env bash
# Check the actual OS build graph without building the app or activating the host.
set -euo pipefail
cd "$(dirname "$0")/.."

system_drv=$(nix eval --raw .#nixosConfigurations.cyberspace.config.system.build.toplevel.drvPath)
deps=$(nix-store --query --requisites "$system_drv")
# Match the app and its npm dependency derivation, not the systemd unit or release helper.
if grep -E '/[0-9a-z]{32}-cyberspace-budget-[0-9][^/]*\.drv$' <<<"$deps"; then
  echo 'Host build depends on the budget application. Deploy it through the release profile instead.' >&2
  exit 1
fi
printf 'Budget app absent from host build graph: %s\n' "$system_drv"
