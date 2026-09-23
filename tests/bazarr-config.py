"""Exercise the evaluated startup script with test-only API credentials.

Run with a Python interpreter providing PyYAML, from the repository root.
No production state, credentials, or API endpoints are accessed.
"""
import os
from pathlib import Path
import subprocess
import tempfile
import yaml

script = subprocess.check_output([
    "nix", "eval", "--raw",
    ".#nixosConfigurations.cyberspace.config.systemd.services.bazarr.preStart",
], text=True)
with tempfile.TemporaryDirectory(prefix="bazarr-config-test-") as directory:
    root = Path(directory)
    credentials = root / "credentials"
    credentials.mkdir()
    for name in ("sonarr", "radarr"):
        (credentials / f"{name}-api-key").write_text(f"test-only-{name}\n")
    env = dict(os.environ, CREDENTIALS_DIRECTORY=str(credentials))
    script = script.replace("/var/lib/bazarr", str(root / "state"))
    path = root / "state/config/config.yaml"

    def run():
        return subprocess.run(["bash", "-eu", "-c", script], env=env, capture_output=True, text=True)

    assert run().returncode == 0
    settings = yaml.safe_load(path.read_text())
    for name, port in (("sonarr", 8989), ("radarr", 7878)):
        assert settings["general"][f"use_{name}"] is True
        assert settings[name] == {
            "ip": "127.0.0.1", "port": port, "ssl": False,
            "base_url": "/", "apikey": f"test-only-{name}",
        }
    assert settings["general"]["ip"] == "127.0.0.1"
    assert path.stat().st_mode & 0o777 == 0o600
    settings["general"]["enabled_providers"] = ["test-provider"]
    settings["sonarr"]["only_monitored"] = True
    path.write_text(yaml.safe_dump(settings))
    (credentials / "sonarr-api-key").write_text("test-only-rotated")
    assert run().returncode == 0
    settings = yaml.safe_load(path.read_text())
    assert settings["sonarr"]["apikey"] == "test-only-rotated"
    assert settings["sonarr"]["only_monitored"] is True
    assert settings["general"]["enabled_providers"] == ["test-provider"]
    before = path.read_bytes()
    (credentials / "radarr-api-key").write_text("")
    assert run().returncode != 0
    assert path.read_bytes() == before
    print("PASS: both integrations, runtime credentials, key rotation, setting preservation, permissions, empty-key rejection")
