#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
pin=pkgs/omp/release.json
release=$(curl -fsSL https://api.github.com/repos/can1357/oh-my-pi/releases/latest)
version=$(jq -er '.tag_name | capture("^v(?<v>[0-9]+\\.[0-9]+\\.[0-9]+)$").v' <<<"$release")
digest=$(jq -er '.assets[] | select(.name == "omp-linux-arm64") | .digest | capture("^sha256:(?<h>[0-9a-f]{64})$").h' <<<"$release")
hash=$(nix hash convert --hash-algo sha256 --to sri "$digest")
tmp=$(mktemp "${pin}.XXXXXX"); trap 'rm -f "$tmp"' EXIT
jq -cn --arg version "$version" --arg hash "$hash" '{version:$version,hash:$hash}' > "$tmp"
if ! cmp -s "$tmp" "$pin"; then chmod 644 "$tmp"; mv "$tmp" "$pin"; fi
out=$(nix build --no-link --print-out-paths .#omp)
"$out/bin/omp" --version
printf '%s\n' 'Pin checked and package built. Deploy via the usual Cyberspace NixOS rebuild.'