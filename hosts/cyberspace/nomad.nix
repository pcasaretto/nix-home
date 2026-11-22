{
  config,
  lib,
  pkgs,
  ...
}: let
  inherit (config.services.cyberspace) domain ports;
  revision = "54ee30a44902e5c252b477f8685c26ec3064ab72";
  # Security rebuild: new tag prevents reusing the pre-fix image/archive.
  image = "localhost/project-nomad:${revision}-security-20261031";
  # 3.8.2, ARM64 manifest present; refreshed Alpine dependencies.
  kiwixImage = "ghcr.io/kiwix/kiwix-serve@sha256:e478554a9920412eeb5ce1d73f24e4b28445ebed233187cdd03c623c32be46a5";
  source = builtins.fetchTarball {
    url = "https://github.com/Crosstalk-Solutions/project-nomad/archive/${revision}.tar.gz";
    sha256 = "1j99zk2q6h7frzb246ja5z4w0lsh6pgs4qj2mc56czfqjypnv8g4";
  };
  baseImage = "localhost/project-nomad:${revision}";
  # Patch the already validated ARM64 app image in-place as a new image layer.
  # A clean upstream rebuild currently fails when libzim's downloader silently
  # leaves a partial archive; retain the previous compiled app and update OS libs.
  securityDockerfile = pkgs.writeText "nomad-security.Dockerfile" ''
    FROM ${baseImage}
    RUN set -eux; \
        apt-get update; \
        apt-get upgrade -y; \
        dpkg --compare-versions "$(dpkg-query -W libbrotli1 | cut -f 2)" ge '1.0.9-2+deb12u1'; \
        test "$(node --version)" = 'v22.23.4'; \
        rm -rf /var/lib/apt/lists/*
  '';
  # Replace the upstream image's Go 1.24.6 gosu (entrypoint privilege drop)
  # with the current upstream release built by the patched host Go toolchain.
  fixedGosu = pkgs.gosu.overrideAttrs (final: prev: {
    version = "1.20";
    src = pkgs.fetchFromGitHub {
      owner = "tianon";
      repo = "gosu";
      rev = final.version;
      hash = "sha256-uF7ZxW56NqFbTizXrttXT+l6yq+6ptSc1csYDNu1Gnw=";
    };
    vendorHash = "sha256-wu5xczAvRH3CqsE+1+0w4aoxrM5RYm/yZSeXilKH1Jc=";
  });
  fixedCertifiWheel = pkgs.fetchurl {
    url = "https://files.pythonhosted.org/packages/c4/51/29046e48f693c54e5b7412216d447a1d8362c9653148d98c02cdf65fa733/certifi-2026.10.19-py3-none-any.whl";
    hash = "sha256-QtNTQMxbm6eOgY3b/wxbHCt3neRIo0D9G5ifX6hnDhs=";
  };
  mysqlImage = "localhost/nomad-mysql:8.4.13-security-20261105";
  mysqlBuildContext = pkgs.runCommand "nomad-mysql-security-context" {nativeBuildInputs = [pkgs.unzip];} ''
    mkdir -p $out/certifi
    cp ${fixedGosu}/bin/gosu $out/gosu
    unzip -q ${fixedCertifiWheel} -d $out/certifi
  '';
  mysqlSecurityDockerfile = pkgs.writeText "nomad-mysql-security.Dockerfile" ''
    FROM mysql:8.4.13@sha256:a81d043930e51745522bd5c430961cf8286f0a23f0a9a2a6e0108f7ea71b0902
    COPY gosu /usr/local/bin/gosu
    COPY certifi/ /usr/lib/mysqlsh/lib/python3.13/site-packages/
    RUN set -eu; \
        rm -rf /usr/lib/mysqlsh/lib/python3.13/site-packages/certifi-2026.2.25.dist-info; \
        gosu --version | grep -F '1.20 (go1.26.10'; \
        test -s /usr/lib/mysqlsh/lib/python3.13/site-packages/certifi-2026.10.19.dist-info/METADATA
  '';
  root = "/var/lib/project-nomad";
  bulkRoot = "/mnt/external/nomad/storage";
  nasGuard = pkgs.writeShellScript "nomad-nas-ready" ''
    set -euo pipefail
    # Check the real export every time, including Docker's automatic restart
    # path. Never accept an empty local directory below an absent NAS mount.
    # findmnt can include covered mounts (including systemd's autofs).
    # Inspect the last/topmost entry without filtering away a local overmount.
    mapfile -t mounts < <(${pkgs.util-linux}/bin/findmnt -rn -T /mnt/external -o TARGET,SOURCE,FSTYPE)
    actual="''${mounts[-1]:-}"
    expected='/mnt/external ${config.fileSystems."/mnt/external".device}'
    [[ "$actual" == "$expected nfs" || "$actual" == "$expected nfs4" ]]
  '';
  # The upstream ARM64 image's bundled jemalloc assumes 4 KiB pages. Nixpkgs
  # links a page-size-compatible allocator for this 16 KiB-page Asahi host.
  qdrantName = "localhost/nomad-qdrant:${qdrantImage.imageTag}";
  qdrantImage = pkgs.dockerTools.buildLayeredImage {
    name = "localhost/nomad-qdrant";
    contents = [pkgs.qdrant pkgs.cacert];
    extraCommands = ''
      mkdir -p qdrant/storage qdrant/snapshots tmp
      chmod 1777 tmp
    '';
    config = {
      Cmd = ["${pkgs.qdrant}/bin/qdrant"];
      WorkingDir = "/qdrant";
      Env = [
        "QDRANT__SERVICE__HOST=0.0.0.0"
        "QDRANT__STORAGE__STORAGE_PATH=/qdrant/storage"
        "QDRANT__STORAGE__SNAPSHOTS_PATH=/qdrant/snapshots"
        "QDRANT__TELEMETRY_DISABLED=true"
      ];
    };
  };
  compose = pkgs.writeText "nomad-compose.json" (builtins.toJSON {
    name = "project-nomad";
    networks.default.driver_opts."com.docker.network.bridge.host_binding_ipv4" = "127.0.0.1";
    services = {
      admin = {
        inherit image;
        container_name = "nomad_admin";
        restart = "unless-stopped";
        ports = ["127.0.0.1:${toString ports.apps.nomad}:8080"];
        volumes = [
          "${bulkRoot}:/app/storage"
          "${root}/storage/logs:/app/storage/logs"
          "/var/run/docker.sock:/var/run/docker.sock"
        ];
        env_file = ["${root}/admin.env"];
        environment = {
          NODE_ENV = "production";
          NOMAD_STORAGE_PATH = bulkRoot;
          PORT = "8080";
          HOST = "0.0.0.0";
          URL = "https://nomad.${domain}";
          LOG_LEVEL = "info";
          DB_HOST = "mysql";
          DB_PORT = "3306";
          DB_DATABASE = "nomad";
          DB_NAME = "nomad";
          DB_USER = "nomad_user";
          DB_SSL = "false";
          REDIS_HOST = "redis";
          REDIS_PORT = "6379";
        };
        depends_on = {
          mysql.condition = "service_healthy";
          redis.condition = "service_healthy";
        };
        healthcheck = {
          test = ["CMD" "curl" "-f" "http://localhost:8080/api/health"];
          interval = "30s";
          timeout = "10s";
          retries = 5;
          start_period = "120s";
        };
      };
      qdrant = {
        image = qdrantName;
        container_name = "nomad_qdrant";
        restart = "unless-stopped";
        volumes = [
          "${root}/storage/qdrant:/qdrant/storage"
          "${root}/storage/qdrant-snapshots:/qdrant/snapshots"
        ];
        cap_drop = ["ALL"];
        security_opt = ["no-new-privileges:true"];
        # No published host ports; only the private NOMAD network can query it.
      };
      ollama-host = {
        image = "alpine/socat@sha256:ddd23445c3b0c1914781af91c618a749c613789cfea4e6e3a50e97d25ad02789";
        container_name = "nomad_ollama_host";
        # Ollama permits this Host header by default; arbitrary Docker service
        # names are rejected by its localhost DNS-rebinding protection.
        networks.default.aliases = ["host.docker.internal"];
        restart = "unless-stopped";
        # No host ports, GPU devices, or model directory. Only this Unix socket
        # crosses the host/container boundary; native Ollama stays localhost-only.
        command = ["TCP-LISTEN:11434,fork,reuseaddr" "UNIX-CONNECT:/run/ollama/api.sock"];
        volumes = ["/run/nomad-ollama:/run/ollama:ro"];
        read_only = true;
        cap_drop = ["ALL"];
        security_opt = ["no-new-privileges:true"];
        pids_limit = 64;
        mem_limit = "64m";
      };
      mysql = {
        # Fresh 8.4 LTS data directory; preserve mysql/ (8.0) for rollback.
        # Rebuilt from the pinned 8.4.13 image with fixed gosu and certifi.
        image = mysqlImage;
        container_name = "nomad_mysql";
        restart = "unless-stopped";
        env_file = ["${root}/mysql.env"];
        environment = {
          MYSQL_DATABASE = "nomad";
          MYSQL_USER = "nomad_user";
        };
        volumes = ["${root}/mysql84:/var/lib/mysql"];
        healthcheck = {
          test = ["CMD" "mysqladmin" "ping" "-h" "localhost"];
          interval = "10s";
          timeout = "5s";
          retries = 30;
        };
      };
      redis = {
        image = "redis:7-alpine@sha256:12bd99f4555ce357cbe0c950ad42c7a86f76e807244995f0ad0a6b8949c3518a";
        container_name = "nomad_redis";
        restart = "unless-stopped";
        command = ["redis-server" "--appendonly" "yes"];
        volumes = ["${root}/redis:/data"];
        healthcheck = {
          test = ["CMD" "redis-cli" "ping"];
          interval = "10s";
          timeout = "5s";
          retries = 10;
        };
      };
    };
  });
  docker = pkgs.unstable.docker;
  composeCommand = "${pkgs.unstable.docker-compose}/bin/docker-compose -f ${compose}";
  # Socket access is root-equivalent. Never expose this UI through Funnel.
  adminAccess = ''
    @crossSite header Sec-Fetch-Site cross-site
    respond @crossSite "Cross-site management requests are forbidden" 403
    @untrusted not remote_ip 127.0.0.1 ::1 100.64.0.0/10 fd7a:115c:a1e0::/48
    respond @untrusted "Management requires Tailscale or a local SSH tunnel" 403
  '';
  access = ''
    @untrusted not remote_ip private_ranges 100.64.0.0/10
    respond @untrusted "Private network only" 403
  '';
in {
  # NOMAD uses Docker's API to manage its library apps. Keep existing declarative
  # OCI workloads on Podman; do not change oci-containers.backend.
  virtualisation.docker = {
    enable = true;
    package = docker;
    daemon.settings = {
      # Child apps often omit HostIp. Fail closed instead of bypassing the
      # NixOS firewall with Docker's public port publishing rules.
      ip = "127.0.0.1";
      default-network-opts.bridge."com.docker.network.bridge.host_binding_ipv4" = "127.0.0.1";
      log-driver = "journald";
    };
  };

  # All Docker workloads on this host belong to NOMAD. Gate the daemon too:
  # otherwise restart=unless-stopped could bypass the application unit on boot.
  systemd.services.docker = {
    requires = ["nas-storage-ready.service"];
    after = ["nas-storage-ready.service"];
    unitConfig.RequiresMountsFor = [bulkRoot];
    serviceConfig.ExecStartPre = lib.mkBefore [nasGuard];
  };

  systemd.sockets.nomad-ollama = {
    description = "Private NOMAD access to native Ollama";
    wantedBy = ["sockets.target"];
    socketConfig = {
      ListenStream = "/run/nomad-ollama/api.sock";
      SocketMode = "0600";
      DirectoryMode = "0700";
      RemoveOnStop = true;
    };
  };
  systemd.services.nomad-ollama = {
    description = "Forward the private NOMAD Unix socket to native Ollama";
    requires = ["ollama.service"];
    after = ["ollama.service"];
    serviceConfig = {
      ExecStart = "${pkgs.systemd}/lib/systemd/systemd-socket-proxyd --exit-idle-time=5min 127.0.0.1:${toString ports.ai.ollama}";
      DynamicUser = true;
      PrivateTmp = true;
      ProtectSystem = "strict";
      ProtectHome = true;
      NoNewPrivileges = true;
      RestrictAddressFamilies = ["AF_UNIX" "AF_INET" "AF_INET6"];
      IPAddressDeny = "any";
      IPAddressAllow = "localhost";
    };
  };

  systemd.services.project-nomad = {
    description = "Project NOMAD offline knowledge server";
    wantedBy = ["multi-user.target"];
    requires = ["docker.service" "nomad-ollama.socket" "nas-storage-ready.service"];
    after = ["docker.service" "nomad-ollama.socket" "nas-storage-ready.service" "network-online.target"];
    wants = ["network-online.target"];
    path = [docker pkgs.coreutils pkgs.openssl];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      StateDirectory = "project-nomad";
      StateDirectoryMode = "0700";
      UMask = "0077";
      TimeoutStartSec = "45min";
      TimeoutStopSec = "120s";
      ExecStop = "${composeCommand} stop --timeout 60";
      ExecStartPre = [nasGuard];
    };
    script = ''
      # Kiwix runs unprivileged and needs to traverse its bind-mount root.
      # The parent StateDirectory remains 0700 to protect generated secrets.
      install -d -m 0755 ${root}/storage/logs ${bulkRoot} ${bulkRoot}/zim
      if [ ! -e ${root}/admin.env ] && [ ! -e ${root}/mysql.env ]; then
        password=$(openssl rand -hex 32)
        printf 'APP_KEY=%s\nDB_PASSWORD=%s\n' "$(openssl rand -hex 32)" "$password" > ${root}/admin.env.tmp
        printf 'MYSQL_ROOT_PASSWORD=%s\nMYSQL_PASSWORD=%s\n' "$(openssl rand -hex 32)" "$password" > ${root}/mysql.env.tmp
        mv ${root}/mysql.env.tmp ${root}/mysql.env
        mv ${root}/admin.env.tmp ${root}/admin.env
      fi
      test -s ${root}/admin.env
      test -s ${root}/mysql.env
      # The 8.4 data directory must be restored and verified before activation.
      # Fail closed rather than letting Docker silently initialize an empty DB.
      test -s ${root}/mysql84/auto.cnf
      test -s ${root}/mysql84-ready.sha256
      # Upstream publishes amd64 only. A validated ARM64 base image is kept
      # locally (or loaded from the saved recovery archive). Build from pinned
      # source only on an entirely new host, then apply Debian security updates.
      if ! docker image inspect ${baseImage} >/dev/null 2>&1; then
        if [ -s ${root}/images/admin-${revision}.tar ]; then
          docker load --input ${root}/images/admin-${revision}.tar
        else
          docker build --pull --build-arg TARGETARCH=arm64 --build-arg VERSION=source-${revision} \
            --build-arg VCS_REF=${revision} -t ${baseImage} ${source}
        fi
        docker image inspect ${baseImage} >/dev/null
      fi
      if ! docker image inspect ${image} >/dev/null 2>&1; then
        docker build --no-cache -f ${securityDockerfile} -t ${image} ${source}
        docker image inspect ${image} >/dev/null
      fi
      if ! docker image inspect ${mysqlImage} >/dev/null 2>&1; then
        docker build --pull=false -f ${mysqlSecurityDockerfile} -t ${mysqlImage} ${mysqlBuildContext}
        docker image inspect ${mysqlImage} >/dev/null
      fi
      if ! docker image inspect ${qdrantName} >/dev/null 2>&1; then
        docker load --input ${qdrantImage}
      fi
      # One-time adoption of NOMAD's stock, incompatible Qdrant container.
      # Its persistent bind-mounted storage is preserved; no volumes are deleted.
      if docker container inspect nomad_qdrant >/dev/null 2>&1; then
        current=$(docker inspect --format '{{.Config.Image}}' nomad_qdrant)
        if [ "$current" != '${qdrantName}' ]; then
          storage=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/qdrant/storage"}}{{.Source}}{{end}}{{end}}' nomad_qdrant)
          if [ "$storage" != '${root}/storage/qdrant' ]; then
            echo "Refusing to adopt Qdrant with unexpected persistent storage" >&2
            exit 1
          fi
          docker stop --time 30 nomad_qdrant
          docker rm nomad_qdrant
        fi
      fi
      ${composeCommand} up -d --wait --wait-timeout 300 --pull missing
      # Pin Qdrant and Kiwix catalog entries to their verified local images.
      # Parameterized updates affect exactly one row per service.
      docker exec --env NOMAD_QDRANT_IMAGE=${qdrantName} \
        --env NOMAD_KIWIX_IMAGE=${kiwixImage} nomad_admin node --input-type=module -e '
        import mysql from "mysql2/promise";
        const db = await mysql.createConnection({
          host: process.env.DB_HOST, user: process.env.DB_USER,
          password: process.env.DB_PASSWORD, database: process.env.DB_DATABASE
        });
        try {
          for (const [name, image] of [
            ["nomad_qdrant", process.env.NOMAD_QDRANT_IMAGE],
            ["nomad_kiwix_server", process.env.NOMAD_KIWIX_IMAGE],
          ]) {
            const [result] = await db.execute(
              "UPDATE services SET container_image=?, is_user_modified=1, auto_update_enabled=0 WHERE service_name=?",
              [image, name]
            );
            if (result.affectedRows !== 1) throw new Error(`Expected exactly one catalog row for ''${name}`);
          }
        } finally { await db.end(); }
      '
    '';
  };

  services.cyberspace.registeredServices.nomad = {
    name = "Project NOMAD";
    description = "Offline knowledge, reference library, maps and education";
    url = "https://nomad.${domain}";
    icon = "📚";
    port = ports.apps.nomad;
    tags = ["offline" "education" "reference"];
  };
  services.caddy.virtualHosts."nomad.${domain}".extraConfig = ''
    ${config.services.cyberspace.tlsConfig}
    ${adminAccess}
    reverse_proxy 127.0.0.1:${toString ports.apps.nomad}
  '';
  # Management fallback without external DNS/TLS; still tailnet/local-only.
  services.caddy.virtualHosts."http://:${toString ports.apps.nomadOffline}".extraConfig = ''
    ${adminAccess}
    reverse_proxy 127.0.0.1:${toString ports.apps.nomad}
  '';
  services.caddy.virtualHosts."kiwix.${domain}".extraConfig = ''
    ${config.services.cyberspace.tlsConfig}
    ${access}
    reverse_proxy 127.0.0.1:8090
  '';
  services.caddy.virtualHosts."http://:${toString ports.apps.nomadLibrary}".extraConfig = ''
    ${access}
    reverse_proxy 127.0.0.1:8090
  '';
  networking.firewall.interfaces = {
    wlan0.allowedTCPPorts = [ports.apps.nomadOffline ports.apps.nomadLibrary];
    enu1u4.allowedTCPPorts = [ports.apps.nomadOffline ports.apps.nomadLibrary];
    tailscale0.allowedTCPPorts = [ports.apps.nomadOffline ports.apps.nomadLibrary];
  };
}
