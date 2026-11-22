#!/usr/bin/env bash
# Run from the repository root. These checks do not activate the host.
set -euo pipefail
config=$(nix eval --option eval-cache false --json .#nixosConfigurations.cyberspace.config --apply 'c: {
  backend = c.virtualisation.oci-containers.backend;
  ollamaHost = c.services.ollama.host;
  ollamaSocket = c.systemd.sockets.nomad-ollama.socketConfig.ListenStream;
  ollamaPackage = c.services.ollama.package.drvPath;
  socketMode = c.systemd.sockets.nomad-ollama.socketConfig.SocketMode;
  socketDirectoryMode = c.systemd.sockets.nomad-ollama.socketConfig.DirectoryMode;
  proxyDynamicUser = c.systemd.services.nomad-ollama.serviceConfig.DynamicUser;
  proxyRequires = c.systemd.services.nomad-ollama.requires;
  docker = c.virtualisation.docker.enable;
  dockerRequires = c.systemd.services.docker.requires;
  dockerMounts = c.systemd.services.docker.unitConfig.RequiresMountsFor;
  dockerGuards = c.systemd.services.docker.serviceConfig.ExecStartPre;
  dockerBind = c.virtualisation.docker.daemon.settings.ip;
  bridgeBind = c.virtualisation.docker.daemon.settings.default-network-opts.bridge."com.docker.network.bridge.host_binding_ipv4";
  adminAccess = c.services.caddy.virtualHosts."nomad.cyberspace.pcasaretto.com".extraConfig;
  offlineAccess = c.services.caddy.virtualHosts."http://:8089".extraConfig;
  libraryAccess = c.services.caddy.virtualHosts."http://:8092".extraConfig;
  unit = {
    inherit (c.systemd.services.project-nomad) requires;
    inherit (c.systemd.services.project-nomad.serviceConfig) StateDirectoryMode UMask;
  };
  hosts = builtins.attrNames c.services.caddy.virtualHosts;
  offlinePort = c.services.cyberspace.ports.apps.nomadOffline;
  interfaces = builtins.mapAttrs (_: v: { inherit (v) allowedTCPPorts; }) c.networking.firewall.interfaces;
}')
jq -e '
  .backend == "podman" and .docker and .dockerBind == "127.0.0.1" and
  (.dockerRequires | index("nas-storage-ready.service") != null) and
  (.dockerMounts | index("/mnt/external/nomad/storage") != null) and
  (.dockerGuards | map(tostring) | any(contains("nomad-nas-ready"))) and
  .ollamaHost == "127.0.0.1" and (.ollamaPackage | contains("ollama")) and
  .socketMode == "0600" and .socketDirectoryMode == "0700" and
  .proxyDynamicUser and (.proxyRequires | index("ollama.service") != null) and
  .ollamaSocket == "/run/nomad-ollama/api.sock" and
  (.unit.requires | index("nomad-ollama.socket") != null) and
  (.unit.requires | index("nas-storage-ready.service") != null) and
  .bridgeBind == "127.0.0.1" and
  (.adminAccess | contains("Management requires Tailscale")) and
  (.adminAccess | contains("Sec-Fetch-Site cross-site")) and
  (.offlineAccess | contains("Management requires Tailscale")) and
  (.libraryAccess | contains("private_ranges")) and
  (.libraryAccess | contains("reverse_proxy 127.0.0.1:8090")) and
  (.interfaces.wlan0.allowedTCPPorts | index(8092) != null) and
  (.interfaces.enu1u4.allowedTCPPorts | index(8092) != null) and
  (.interfaces.tailscale0.allowedTCPPorts | index(8092) != null) and
  (.unit.requires | index("docker.service") != null) and
  .unit.StateDirectoryMode == "0700" and
  .unit.UMask == "0077" and
  (.hosts | index("nomad.cyberspace.pcasaretto.com") != null) and
  (.hosts | index("http://:8089") != null) and
  (.interfaces.wlan0.allowedTCPPorts | index(8089) != null) and
  (.interfaces.tailscale0.allowedTCPPorts | index(8089) != null)
' <<< "$config"
script=$(nix eval --option eval-cache false --raw .#nixosConfigurations.cyberspace.config.systemd.services.project-nomad.script)
bash -n <<< "$script"
[[ "$script" == *"docker build --no-cache -f"* ]]
[[ "$script" == *"-security-20261031"* ]]
[[ "$script" == *"NOMAD_KIWIX_IMAGE=ghcr.io/kiwix/kiwix-serve@sha256:"* ]]
[[ "$script" == *"test -s /var/lib/project-nomad/mysql84/auto.cnf"* ]]
[[ "$script" == *"docker build --pull=false -f"*"nomad-mysql-security.Dockerfile"* ]]
[[ "$script" == *"localhost/nomad-mysql:8.4.13-security-20261105"* ]]
compose_path=$(grep -oE '/nix/store/[^[:space:]]+-nomad-compose.json' <<< "$script" | head -1)
[[ -n "$compose_path" ]]
jq -e '.services.mysql.image == "localhost/nomad-mysql:8.4.13-security-20261105" and (.services.mysql.volumes | index("/var/lib/project-nomad/mysql84:/var/lib/mysql") != null)' "$compose_path" >/dev/null
printf 'NOMAD deployment policy and startup syntax: PASS\n'
