{ lib, writeShellApplication, runCommand, worker }:

let
  dispatcher = writeShellApplication {
    name = "budget-preview-release";
    text = ''
      fail() { echo "budget-preview-release: $*" >&2; exit 2; }
      [[ $# -ge 1 ]] || fail "usage: budget-preview-release deploy STORE_PATH | rollback"
      command=$1
      shift
      case "$command" in
        deploy)
          [[ $# -eq 1 && "$1" =~ ^/nix/store/[0-9a-z]{32}-cyberspace-budget-[^/]+$ ]] ||
            fail "usage: budget-preview-release deploy STORE_PATH"
          ;;
        rollback)
          [[ $# -eq 0 ]] || fail "usage: budget-preview-release rollback"
          ;;
        *) fail "unknown command '$command'; use deploy or rollback" ;;
      esac
      exec /run/wrappers/bin/pkexec --disable-internal-agent ${lib.escapeShellArg "${worker}/bin/budget-preview-release"} "$command" "$@"
    '';
  };
in
runCommand "budget-preview-dispatch" { } ''
  mkdir -p "$out/bin" "$out/share/polkit-1/actions"
  ln -s ${dispatcher}/bin/budget-preview-release "$out/bin/budget-preview-release"
  cat > "$out/share/polkit-1/actions/com.pcasaretto.budget.preview-release.policy" <<'POLICY'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE policyconfig PUBLIC
 "-//freedesktop//DTD PolicyKit Policy Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/PolicyKit/1/policyconfig.dtd">
<policyconfig>
  <action id="com.pcasaretto.budget.preview-release">
    <description>Deploy or roll back the budget preview</description>
    <message>Authentication is required to deploy or roll back the budget preview</message>
    <defaults>
      <allow_any>no</allow_any>
      <allow_inactive>no</allow_inactive>
      <allow_active>no</allow_active>
    </defaults>
    <annotate key="org.freedesktop.policykit.exec.path">${worker}/bin/budget-preview-release</annotate>
  </action>
</policyconfig>
POLICY
''
