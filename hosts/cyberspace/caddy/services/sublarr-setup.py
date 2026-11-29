"""Ensure Sublarr has the loopback Sonarr/Radarr connections.

Runs as a systemd oneshot after podman-sublarr. The API is localhost-only and
unauthenticated in this deployment, so no Sublarr credential is needed here.
The *arr keys come from systemd credentials, never from the Nix store.
"""

import json
import os
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen

BASE = os.environ.get("SUBLARR_URL", "http://127.0.0.1:5765")


def request(path, method="GET", payload=None):
    data = json.dumps(payload).encode() if payload is not None else None
    headers = {"Content-Type": "application/json"} if data else {}
    with urlopen(Request(f"{BASE}{path}", data=data, headers=headers, method=method), timeout=10) as response:
        body = response.read()
        return json.loads(body) if body else None


def wait_for_api():
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        try:
            request("/api/v1/health")
            return
        except (OSError, URLError, json.JSONDecodeError):
            time.sleep(1)
    raise RuntimeError("Sublarr API did not become ready")


def merged(instances, wanted):
    by_url = {instance["url"]: instance for instance in instances if instance.get("url")}
    existing = by_url.get(wanted["url"])
    by_url[wanted["url"]] = {**existing, **wanted} if existing else wanted
    return list(by_url.values())


def main():
    credentials = Path(os.environ["CREDENTIALS_DIRECTORY"])
    sonarr_key = (credentials / "sonarr-api-key").read_text().strip()
    radarr_key = (credentials / "radarr-api-key").read_text().strip()
    if not sonarr_key or not radarr_key:
        raise RuntimeError("empty *arr credential")

    wait_for_api()
    updates = {}

    existing_sonarr = request("/api/v1/sonarr/instances")
    existing_radarr = request("/api/v1/radarr/instances")
    sonarr = merged(
        existing_sonarr,
        {"id": "sonarr", "name": "Sonarr", "url": "http://127.0.0.1:8989", "api_key": sonarr_key},
    )
    radarr = merged(
        existing_radarr,
        {"id": "radarr", "name": "Radarr", "url": "http://127.0.0.1:7878", "api_key": radarr_key},
    )
    current = request("/api/v1/config")
    key = lambda item: (item.get("id"), item.get("url"), item.get("api_key"))
    if {key(item) for item in sonarr} != {key(item) for item in existing_sonarr}:
        updates["sonarr_instances_json"] = json.dumps(sonarr)
    if {key(item) for item in radarr} != {key(item) for item in existing_radarr}:
        updates["radarr_instances_json"] = json.dumps(radarr)
    if not (current.get("path_mapping") or "").strip():
        updates["path_mapping"] = "/mnt/external/media=/media"
    if not current.get("ollama_model") or current["ollama_model"] == "qwen2.5:14b-instruct":
        updates["ollama_model"] = "qwen3:latest"

    if updates:
        request("/api/v1/config", method="PUT", payload=updates)
        print(f"Sublarr connections updated: {', '.join(sorted(updates))}")
    else:
        print("Sublarr connections already configured")


if __name__ == "__main__":
    main()
