{ lib, writeShellApplication, nix, systemd, curl, util-linux, coreutils, findutils, profile, port }:

writeShellApplication {
  name = "budget-preview-release";
  runtimeInputs = [ nix systemd curl util-linux coreutils findutils ];
  text = ''
    readonly profile=${lib.escapeShellArg profile}
    readonly unit=cyberspace-budget.service
    readonly health_url=${lib.escapeShellArg "http://127.0.0.1:${toString port}/health"}

    fail() { echo "budget-preview-release: $*" >&2; exit 1; }
    [[ $(id -u) -eq 0 ]] || fail "use the installed budget-preview-release command"
    [[ $# -ge 1 ]] || fail "usage: budget-preview-release deploy STORE_PATH | rollback"
    command=$1
    shift

    exec 9>/run/cyberspace-budget-preview-release.lock
    flock -n 9 || fail "another budget release is in progress"

    profile_exists=false
    if [[ -e "$profile" || -L "$profile" ]]; then
      [[ -L "$profile" && -x "$profile/bin/cyberspace-budget-api" && -f "$profile/share/cyberspace-budget/web/index.html" ]] ||
        fail "preview profile exists but is invalid; refusing release"
      profile_exists=true
    fi

    # Refuse to touch system state until bootstrap has installed the exact unit wiring.
    unit_exec=$(systemctl show "$unit" --property=ExecStart --value 2>/dev/null) || fail "cannot inspect $unit; bootstrap the unit before using this command"
    [[ -n "$unit_exec" ]] || fail "$unit is not installed; bootstrap the unit before using this command"
    [[ "$unit_exec" == *"path=$profile/bin/cyberspace-budget-api ;"* ]] ||
      fail "$unit ExecStart does not use the preview profile; refusing release"

    case "$command" in
      deploy)
        [[ $# -eq 1 ]] || fail "usage: budget-preview-release deploy STORE_PATH"
        target=$1
        [[ "$target" =~ ^/nix/store/[0-9a-z]{32}-cyberspace-budget-[^/]+$ && -d "$target" ]] ||
          fail "expected the store output printed by nix build ./pkgs/cyberspace-budget"
        [[ "$(readlink -e -- "$target")" == "$target" ]] ||
          fail "store output must be a canonical path, not a symlink"
        nix-store --check-validity "$target" >/dev/null 2>&1 ||
          fail "store output must already be registered and valid"
        [[ -f "$target/bin/cyberspace-budget-api" && -x "$target/bin/cyberspace-budget-api" &&
           -f "$target/share/cyberspace-budget/web/index.html" ]] ||
          fail "store output must contain both the budget API and web bundle"
        # Caddy must never follow a release symlink to a host file outside the store.
        invalid=$(find "$target" ! -type d ! -type f -print -quit) || fail "could not inspect store output"
        [[ -z "$invalid" ]] || fail "store output must contain only regular files and directories"
        env -i PATH="$PATH" HOME=/root nix-env --profile "$profile" --set "$target" || fail "could not switch preview profile"
        ;;
      rollback)
        [[ $# -eq 0 ]] || fail "usage: budget-preview-release rollback"
        [[ "$profile_exists" == true ]] || fail "no valid preview profile; deploy an artifact before rollback"
        env -i PATH="$PATH" HOME=/root nix-env --profile "$profile" --rollback || fail "profile has no previous generation to roll back to"
        ;;
      *) fail "unknown command '$command'; use deploy or rollback" ;;
    esac

    if ! systemctl restart "$unit"; then
      echo "budget-preview-release: service restart failed; profile remains switched (use rollback after diagnosis)" >&2
      exit 1
    fi

    for ((attempt=0; attempt<30; attempt++)); do
      if curl --noproxy '*' --fail --silent --max-time 2 "$health_url" >/dev/null; then
        echo "budget-preview-release: $command succeeded; $unit healthy at $(readlink -f "$profile")"
        exit 0
      fi
      sleep 1
    done
    echo "budget-preview-release: health check failed at $health_url; profile remains switched (use rollback after diagnosis)" >&2
    exit 1
  '';
}
