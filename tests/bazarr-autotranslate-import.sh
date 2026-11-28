#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

script=hosts/cyberspace/caddy/services/bazarr-autotranslate-import.sh
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/queue"
touch "$root/Episode.mkv" "$root/Movie.mkv"

count() {
  find "$root/queue" -maxdepth 1 -type f -name '*.path' 2>/dev/null | wc -l
}

BAZARR_AUTOTRANSLATE_QUEUE="$root/queue" \
  sonarr_eventtype=Download \
  sonarr_episodefile_path="$root/Episode.mkv" \
  sh "$script"
[ "$(count)" -eq 1 ]
entry=$(find "$root/queue" -maxdepth 1 -type f -name '*.path')
[ "$(cat "$entry")" = "$root/Episode.mkv" ]

# Test hooks are acknowledged without doing work.
BAZARR_AUTOTRANSLATE_QUEUE="$root/queue" \
  sonarr_eventtype=Test \
  sonarr_episodefile_path="$root/Episode.mkv" \
  sh "$script"
[ "$(count)" -eq 1 ]

# Radarr uses a different path variable.
BAZARR_AUTOTRANSLATE_QUEUE="$root/queue" \
  radarr_eventtype=Download \
  radarr_moviefile_path="$root/Movie.mkv" \
  sh "$script"
[ "$(count)" -eq 2 ]

# Missing files are ignored.
BAZARR_AUTOTRANSLATE_QUEUE="$root/queue" \
  sonarr_eventtype=Download \
  sonarr_episodefile_path="$root/missing.mkv" \
  sh "$script"
[ "$(count)" -eq 2 ]

printf 'PASS: import hook enqueues Sonarr/Radarr paths and ignores Test/missing events\n'
