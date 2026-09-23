"""Configure Telegram through Bazarr's API; never log credential values."""
import json
import os
from pathlib import Path
import time
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import yaml


def configure(data_dir, credentials_dir, port):
    credentials = Path(credentials_dir)
    token = (credentials / "telegram-token").read_text().strip()
    chat = (credentials / "telegram-chat-id").read_text().strip()
    if not token or not chat:
        raise RuntimeError("Empty Telegram credential")
    desired = {"name": "Telegram", "enabled": True, "url": f"tgram://{token}/{chat}"}
    endpoint = f"http://127.0.0.1:{port}/api/system/settings"
    deadline = time.monotonic() + 60
    while True:
        try:
            settings = yaml.safe_load((Path(data_dir) / "config/config.yaml").read_text())
            key = settings["auth"]["apikey"]
            headers = {"X-API-KEY": key}
            with urlopen(Request(endpoint, headers=headers), timeout=5) as response:
                current = json.load(response)
            providers = current["notifications"]["providers"]
            if not any(p["name"] == "Telegram" for p in providers):
                raise RuntimeError("Telegram provider unavailable")
            break
        except (OSError, URLError, KeyError, TypeError):
            if time.monotonic() >= deadline:
                raise RuntimeError("Bazarr API did not become ready") from None
            time.sleep(1)
    if desired not in providers:
        payload = urlencode({"notifications-providers": json.dumps(desired)}).encode()
        with urlopen(Request(endpoint, data=payload, headers=headers), timeout=10) as response:
            if response.status != 204:
                raise RuntimeError("Bazarr rejected notification settings")
    with urlopen(Request(endpoint, headers=headers), timeout=10) as response:
        saved = json.load(response)["notifications"]["providers"]
    if desired not in saved:
        raise RuntimeError("Telegram notification readback failed")
    print("Bazarr Telegram notifications configured and verified")


if __name__ == "__main__":
    configure(os.environ["BAZARR_DATA_DIR"], os.environ["CREDENTIALS_DIRECTORY"], os.environ["BAZARR_PORT"])
