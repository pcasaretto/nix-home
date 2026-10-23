#!/usr/bin/env bash
# Live integration check; run as root on Cyberspace after configuring remote Ollama.
# Uses an already-downloaded model, not a second Ollama server.
set -euo pipefail
base=http://127.0.0.1:8088
curl --fail --silent --show-error --max-time 10 "$base/api/ollama/remote-status" |
  jq -e '.configured == true and .connected == true'
test -z "$(docker ps -a --filter 'name=^/nomad_ollama$' --format '{{.ID}}')"
curl --fail --silent --show-error --max-time 10 "$base/api/rag/health" |
  jq -e '.online == true'
docker inspect nomad_ollama_host | jq -e '
  .[0].HostConfig.PortBindings == {} and
  .[0].HostConfig.ReadonlyRootfs == true and
  (.[0].Mounts | length == 1) and
  .[0].Mounts[0].Source == "/run/nomad-ollama" and
  .[0].Mounts[0].RW == false
'
docker exec nomad_admin curl --fail --silent --show-error --max-time 10 \
  http://host.docker.internal:11434/api/tags | jq -e '.models | length > 0'
curl --fail --silent --show-error --max-time 180 \
  --header 'Content-Type: application/json' \
  --data '{"model":"gemma3:4b","messages":[{"role":"user","content":"Reply with only: NOMAD connection works"}],"stream":false}' \
  "$base/api/ollama/chat" | jq -er '
    .message.content | select(type == "string" and length > 0)
  '
printf 'NOMAD -> private proxy -> native Ollama chat: PASS\n'
