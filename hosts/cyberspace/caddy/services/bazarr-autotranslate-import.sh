#!/bin/sh
# Sonarr/Radarr Custom Script hook: enqueue the imported media file for the
# companion translator. The queue lives on local disk, so a systemd .path unit
# can react immediately without relying on inotify over NFS.
set -eu

queue="${BAZARR_AUTOTRANSLATE_QUEUE:-/var/lib/bazarr-autotranslate/queue}"
event="${sonarr_eventtype:-${radarr_eventtype:-}}"

case "$event" in
  ""|Test|test) exit 0 ;;
esac

path="${sonarr_episodefile_path:-${radarr_moviefile_path:-}}"
[ -n "$path" ] || exit 0
[ -f "$path" ] || exit 0
[ -d "$queue" ] || exit 0

umask 0002
tmp=$(mktemp "$queue/.incoming.XXXXXX")
trap 'rm -f "$tmp"' EXIT HUP INT TERM
printf '%s\n' "$path" >"$tmp"
mv "$tmp" "$queue/$(date +%s%N)-$$.path"
trap - EXIT HUP INT TERM
