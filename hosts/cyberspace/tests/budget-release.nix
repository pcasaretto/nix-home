{ pkgs }:
let
  # Exercise the deployment contract without building or testing the budget app.
  release = pkgs.runCommand "cyberspace-budget-test-release" { } ''
    mkdir -p "$out/bin" "$out/share/cyberspace-budget/web"
    echo 'release test' > "$out/share/cyberspace-budget/web/index.html"
    echo 'healthy' > "$out/share/cyberspace-budget/web/health"
    cat > "$out/bin/cyberspace-budget-api" <<'SCRIPT'
    #!${pkgs.runtimeShell}
    exec ${pkgs.busybox}/bin/httpd -f -p "127.0.0.1:$PORT" -h "$(dirname "$0")/../share/cyberspace-budget/web"
    SCRIPT
    chmod +x "$out/bin/cyberspace-budget-api"
  '';
in
pkgs.testers.runNixOSTest {
  name = "budget-delegated-release";
  nodes.machine = {
    imports = [ ../budget.nix ../ports.nix ../service-registry.nix ];
    services.cyberspace.budget = {
      enable = true;
      environmentFile = "/etc/budget-test.env";
      keylessPreview = { enable = true; releaseUser = "operator"; };
    };
    environment.etc."budget-test.env".text = "";
    users.users.operator.isNormalUser = true;
    users.users.outsider.isNormalUser = true;
    security.sudo.enable = false;
    virtualisation.writableStore = true;
    virtualisation.additionalPaths = [ release ];
  };
  testScript = ''
    machine.start()
    machine.wait_for_unit("multi-user.target")
    profile = "/nix/var/nix/profiles/cyberspace-budget-preview"
    deploy = "/run/current-system/sw/bin/budget-preview-release deploy ${release}"
    machine.fail(f"runuser -u outsider -- {deploy}")
    machine.succeed(f"test ! -L {profile}")
    machine.succeed(f"runuser -u operator -- {deploy}")
    machine.succeed(f"test $(readlink -e {profile}) = ${release}")
    machine.succeed("systemctl is-active cyberspace-budget.service")
  '';
}
