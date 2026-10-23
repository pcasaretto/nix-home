#!/usr/bin/env bash
# Run as root in the host mount namespace after the NAS cutover.
set -euo pipefail
mount_source() {
  docker inspect "$1" --format '{{json .Mounts}}' |
    jq -er --arg destination "$2" '.[] | select(.Destination == $destination) | .Source'
}
test "$(mount_source nomad_admin /app/storage)" = /mnt/external/nomad/storage
test "$(mount_source nomad_admin /app/storage/logs)" = /var/lib/project-nomad/storage/logs
test "$(mount_source nomad_kiwix_server /data)" = /mnt/external/nomad/storage/zim
test "$(mount_source nomad_qdrant /qdrant/storage)" = /var/lib/project-nomad/storage/qdrant
test "$(mount_source nomad_mysql /var/lib/mysql)" = /var/lib/project-nomad/mysql
test "$(mount_source nomad_redis /data)" = /var/lib/project-nomad/redis
curl --fail --silent --show-error --max-time 30 http://127.0.0.1:8088/api/system/info |
  jq -e '.fsSize | any(.mount == "/app/storage" and (.type == "nfs" or .type == "nfs4") and .available > 1000000000000)'
docker exec nomad_admin node --input-type=module -e '
  import { mkdtemp, writeFile, readFile, rename, rm } from "node:fs/promises";
  const dir = await mkdtemp("/app/storage/.nas-write-check-");
  const p = `${dir}/check`;
  try {
    await writeFile(p, "NOMAD_NAS_OK", { flag: "wx" });
    await rename(p, `${p}.renamed`);
    if (await readFile(`${p}.renamed`, "utf8") !== "NOMAD_NAS_OK") throw new Error("NAS read-back mismatch");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
'
printf 'NAS content paths/capacity/read-write and SSD databases: PASS\n'
