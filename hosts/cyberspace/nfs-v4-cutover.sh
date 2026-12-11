#!/usr/bin/env bash
set -Eeuo pipefail

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
mountpoint=/mnt/external
old_source='192.168.4.30:/volume/79703010-a862-4efe-91e6-ae5deda4e519/.srv/.unifi-drive/Shared_Drive/.data'
nfs4_source='192.168.4.30:/Shared_Drive'
probe_mount=/mnt/unifi-drive-v41-check
cutover_started=0

on_error() {
  status=$?
  if (( status != 0 && cutover_started )); then
    echo "Cutover stopped with status $status. Some NAS consumers may remain stopped; inspect the mount before restarting them." >&2
  fi
}
trap on_error ERR

die() {
  echo "ERROR: $*" >&2
  exit 1
}

stop_external_mount() {
  sudo systemctl stop mnt-external.automount || true
  if ! sudo timeout 30 systemctl stop mnt-external.mount; then
    echo "Mount did not stop cleanly; detaching lazily" >&2
    sudo systemctl reset-failed mnt-external.mount || true
    sudo umount -l "$mountpoint" || true
  fi
  if findmnt -rn -M "$mountpoint" -S "$old_source" >/dev/null; then
    die "old NFSv3 export is still attached at $mountpoint"
  fi
}

[[ "$(hostname -s)" == cyberspace ]] || die "run this on cyberspace"
[[ $EUID -ne 0 ]] || die "run as the normal user; the script invokes sudo"

cd "$repo_root"
sudo -v
bash tests/cyberspace-nas-storage-policy.sh
nix build .#nixosConfigurations.cyberspace.config.system.build.toplevel --no-link

old_mount="$(findmnt -rn -M "$mountpoint" -S "$old_source" -t nfs -o OPTIONS)" || die "expected current NFSv3 mount not found"
[[ ",$old_mount," == *,vers=3,* ]] || die "current mount is not NFSv3"
if ! timeout 10 ls "$mountpoint" >/dev/null 2>&1; then
  echo "WARNING: current NFSv3 mount is stale or unresponsive; continuing with cutover" >&2
fi

if findmnt -rn -M "$probe_mount" >/dev/null; then
  sudo umount "$probe_mount"
fi

nas_consumers=(
  subtitle-manager jellyfin jellyfin-admin-init
  radarr radarr-setup radarr-telegram-setup radarr-prowlarr-sync
  sonarr sonarr-setup sonarr-telegram-setup sonarr-prowlarr-sync
  transmission prometheus-transmission-exporter
  prometheus-exportarr-radarr-exporter prometheus-exportarr-sonarr-exporter
  pihole-backup
  paperless-web paperless-consumer paperless-scheduler paperless-task-queue
  paperless-admin-init
)
declare -A was_active=()
pause_units=("${nas_consumers[@]}" project-nomad.service docker.service pihole-backup.timer)
for unit in "${pause_units[@]}"; do
  if [[ "$(systemctl is-active "$unit" || true)" == active ]]; then
    was_active["$unit"]=1
  fi
done

cutover_started=1
sudo systemctl stop pihole-backup.timer
sudo systemctl stop "${nas_consumers[@]}"
sudo systemctl stop project-nomad.service docker.service
sudo systemctl stop paperless-state-ready.service nas-storage-init.service nas-storage-ready.service
stop_external_mount

sudo nixos-rebuild switch --flake "$repo_root#cyberspace"

sudo systemctl reset-failed mnt-external.automount mnt-external.mount || true
sudo systemctl start mnt-external.automount
sudo systemctl start mnt-external.mount
mount_line="$(findmnt -rn -M "$mountpoint" -S "$nfs4_source" -t nfs,nfs4 -o TARGET,SOURCE,FSTYPE,OPTIONS)" || die "NFSv4.1 mount did not come up from the expected export"
printf '%s\n' "$mount_line"
read -r target source fstype options <<<"$mount_line"
[[ $target == "$mountpoint" && $source == "$nfs4_source" ]] || die "mounted target/source did not match"
[[ $fstype == nfs || $fstype == nfs4 ]] || die "unexpected filesystem type: $fstype"
[[ ",$options," == *,vers=4.1,* ]] || die "mount did not negotiate vers=4.1"

sudo systemctl start nas-storage-ready.service nas-storage-init.service
sudo systemctl start paperless-state-ready.service
sudo -u transmission bash -c '
  set -euo pipefail
  file=$(mktemp /mnt/external/downloads/.incomplete/.nfs4-probe.XXXXXX)
  trap '\''rm -f "$file" "$file.renamed"'\'' EXIT
  printf "nfs4-ok" > "$file"
  mv "$file" "$file.renamed"
  test "$(cat "$file.renamed")" = nfs4-ok
  rm "$file.renamed"
'

if [[ ${was_active[docker.service]+active} ]]; then
  sudo systemctl start docker.service
fi
if [[ ${was_active[project-nomad.service]+active} ]]; then
  sudo systemctl start project-nomad.service
fi
restart=()
for unit in "${nas_consumers[@]}"; do
  if [[ ${was_active[$unit]+active} ]]; then
    restart+=("$unit")
  fi
done
if ((${#restart[@]})); then
  sudo systemctl start "${restart[@]}"
fi
if [[ ${was_active[pihole-backup.timer]+active} ]]; then
  sudo systemctl start pihole-backup.timer
fi
if [[ ${was_active[project-nomad.service]+active} ]]; then
  sudo bash hosts/cyberspace/tests/nomad-nas.sh
fi

findmnt -rn -M "$mountpoint" -S "$nfs4_source" -t nfs,nfs4 -o TARGET,SOURCE,FSTYPE,OPTIONS
printf 'NFSv4.1 cutover and consumer checks passed\n'
cutover_started=0

