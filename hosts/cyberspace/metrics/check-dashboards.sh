#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")" && pwd)"
dashboards="$root/dashboards"
expected=(homelab-overview media home-assistant logs)

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

[[ -d "$dashboards" ]] || fail "missing dashboards directory"

for name in "${expected[@]}"; do
  file="$dashboards/$name.json"
  [[ -f "$file" ]] || fail "missing $name.json"
  jq -e . "$file" >/dev/null || fail "$name.json is not valid JSON"
  [[ "$(jq '[.. | objects | .expr? | select(type == "string" and length > 0)] | length' "$file")" -gt 0 ]] \
    || fail "$name.json has no executable queries"
done

actual="$(find "$dashboards" -maxdepth 1 -type f -name '*.json' -printf '%f\n' | sort)"
wanted="$(printf '%s.json\n' "${expected[@]}" | sort)"
[[ "$actual" == "$wanted" ]] || fail "dashboard set differs from the expected four dashboards"

uids="$(jq -r '.uid' "$dashboards"/*.json)"
[[ "$(printf '%s\n' "$uids" | sort -u | wc -l)" -eq "${#expected[@]}" ]] \
  || fail "dashboard UIDs are missing or duplicated"

if grep -RE 'nginx_|nextcloud_|ntfy_|jenkins_|lidarr_|DS_[A-Z]|INFLUXDB|RANCHER|kube_pod|namespace=' "$dashboards"; then
  fail "dashboard references an absent service, datasource, or Kubernetes label model"
fi

while IFS= read -r uid; do
  case "$uid" in
    PBFA97CFB590B2093|P8E80F9AEF21F6940) ;;
    *) fail "dashboard uses unprovisioned datasource UID $uid" ;;
  esac
done < <(jq -r '.. | objects | .datasource? | select(type == "object") | .uid // empty' "$dashboards"/*.json | sort -u)

if [[ -n "${PROMETHEUS_URL:-}" ]]; then
  mapfile -t metrics < <(jq -r '.. | objects | .expr? | select(type == "string")' "$dashboards"/*.json \
    | grep -Eo '[a-zA-Z_:][a-zA-Z0-9_:]*' \
    | grep -E '^(node|sonarr|radarr|prowlarr|transmission|homeassistant|loki)_' \
    | sort -u)
  available="$(curl -fsS "$PROMETHEUS_URL/api/v1/label/__name__/values")"
  for metric in "${metrics[@]}"; do
    jq -e --arg metric "$metric" '.data | index($metric) != null' <<<"$available" >/dev/null \
      || fail "Prometheus does not expose $metric"
  done

  while IFS= read -r expression; do
    query="${expression//\$__rate_interval/5m}"
    query="${query//\$__interval/5m}"
    query="${query//\$__range/24h}"
    response="$(curl -fsSG "$PROMETHEUS_URL/api/v1/query" --data-urlencode "query=$query")"
    jq -e '.status == "success" and (.data.result | length > 0)' <<<"$response" >/dev/null \
      || fail "Prometheus query returned no data: $query"
  done < <(jq -r '.panels[] | select(.datasource.type == "prometheus") | .targets[].expr' "$dashboards"/*.json)
fi

if [[ -n "${LOKI_URL:-}" ]]; then
  while IFS=$'\t' read -r query_type expression; do
    query="${expression//\$__interval/5m}"
    query="${query//\$search/.\*}"
    if [[ "$query_type" == "range" && "$query" != rate* && "$query" != sum* ]]; then
      end="$(date +%s)000000000"
      start="$(date -d '1 hour ago' +%s)000000000"
      response="$(curl -fsSG "$LOKI_URL/loki/api/v1/query_range" \
        --data-urlencode "query=$query" --data-urlencode "start=$start" --data-urlencode "end=$end" --data-urlencode 'limit=10')"
    else
      response="$(curl -fsSG "$LOKI_URL/loki/api/v1/query" --data-urlencode "query=$query")"
    fi
    jq -e '.status == "success" and (.data.result | length > 0)' <<<"$response" >/dev/null \
      || fail "Loki query returned no data: $query"
  done < <(jq -r '.panels[] | select(.datasource.type == "loki") | .targets[] | [(.queryType // "range"),.expr] | @tsv' "$dashboards"/*.json)
fi

printf 'PASS: %s dashboards are valid and grounded in declared datasources%s%s\n' \
  "${#expected[@]}" "${PROMETHEUS_URL:+ and live Prometheus metrics/queries}" "${LOKI_URL:+ and live Loki queries}"
