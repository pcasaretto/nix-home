#!/usr/bin/env bash
# Run as root on Cyberspace after downloading the starter library.
# Exercises the real ZIMs with no container network and removes only its test container.
set -euo pipefail
name="nomad-offline-check-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT

docker run --detach --name "$name" --pull=never --network=none --read-only \
  --volume /mnt/external/nomad/storage/zim:/data:ro \
  ghcr.io/kiwix/kiwix-serve@sha256:e478554a9920412eeb5ce1d73f24e4b28445ebed233187cdd03c623c32be46a5 \
  --library /data/kiwix-library.xml --address=all >/dev/null
pid=$(docker inspect --format '{{.State.Pid}}' "$name")
test "$pid" -gt 0
test -z "$(nsenter -t "$pid" -n -- ip route show default)"
for book in zimgit-medicine_en_2024-08 zimgit-water_en_2024-08 zimgit-food-preparation_en_2025-04 zimgit-knots_en_2024-08 zimgit-post-disaster_en_2024-05; do
  nsenter -t "$pid" -n -- curl --fail --silent --show-error --location \
    --retry 5 --retry-connrefused --retry-delay 1 --max-time 10 \
    --output /dev/null --write-out "$book: HTTP %{http_code}\n" \
    "http://127.0.0.1:8080/content/$book/"
done
signature=$(nsenter -t "$pid" -n -- curl --fail --silent --show-error --max-time 10 \
  --range 0-4 'http://127.0.0.1:8080/content/zimgit-medicine_en_2024-08/files/First%20Aid%20and%20Medicine%20%283%29.pdf')
test "$signature" = '%PDF-'
printf 'First Aid field manual PDF: PASS\n'
printf 'Offline library: PASS (network=none, no default route, real book pages served)\n'
