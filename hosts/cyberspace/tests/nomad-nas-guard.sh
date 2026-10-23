#!/usr/bin/env bash
# Run as root in the host mount namespace after activation. Never hides the
# host's NAS: the negative test uses a private, non-propagating namespace.
set -euo pipefail
guard_record=$(systemctl show docker.service -p ExecStartPre --value)
[[ "$guard_record" =~ path=([^\;\ ]+-nomad-nas-ready) ]]
guard=${BASH_REMATCH[1]}
"$guard"
unshare --mount --propagation private bash -c '
  set -euo pipefail
  mount -t tmpfs -o size=1m tmpfs /mnt/external
  if "$1"; then
    printf "FAIL: guard accepted local storage covering NAS\n" >&2
    exit 1
  fi
' bash "$guard"
"$guard"
printf 'NAS present / local fallback rejection / host mount preserved: PASS\n'
