# Essential Control

A browser-only DPI and polling configurator for the **wired Razer DeathAdder Essential**. Vanilla ES modules, no runtime dependencies, account, telemetry, native helper, driver service, or localhost HID bridge. The optional Node server serves static files only; every HID operation runs in the user's browser.

**Hardware status: unverified.** No physical Razer was available during development. Unit tests use explicitly synthetic WebHID devices; they do not prove a real mouse can be configured. A matching USB ID alone is not proof of browser compatibility. See [HARDWARE-VALIDATION.md](HARDWARE-VALIDATION.md) for the physical acceptance checklist.

## Run

With Nix-provided Node.js 22 or newer:

```sh
cd /srv/nix-home/apps/razer-control
nix shell nixpkgs#nodejs --command npm test
nix shell nixpkgs#nodejs --command npm run build:standalone
nix shell nixpkgs#nodejs --command npm start
```

The standalone build command creates `dist/razer-control.html`, a self-contained artifact that can be opened directly in desktop Chrome/Edge.

The Cyberspace Nix configuration exposes the hosted app at **https://razer.cyberspace.pcasaretto.com** through the existing Caddy service framework. Caddy serves the static files only; the browser connected to the mouse performs all WebHID operations. The NixOS system has not been activated by this work.

Open **http://127.0.0.1:4173** in desktop Chrome or Edge with WebHID enabled by normal browser support. There is no install step. `PORT=4174 npm start` changes the port; the development server always binds to loopback. A static HTTPS host can serve `index.html` and `src/` without Node. Do not open the unbundled `index.html` directly with `file://`: ES module imports can be blocked. A separately produced self-contained bundle can avoid that import restriction, but browser HID availability must still be checked.

On this Nix host, the executed test command was:

```sh
nix shell nixpkgs#nodejs --command npm test
```

## What it does

1. The user explicitly opens the browser's device chooser. Only vendor `1532` with products `006e`, `0071`, or `0098` is requested and accepted.
2. The selected interface's accessible HID collections and feature report descriptors are inspected before opening it.
3. Connection performs **read commands only**: current X/Y DPI and polling. Settings are not authorized until both return validated, plausible responses.
4. Explicit Apply sends a setting, checks the command response, then immediately reads that setting back. Only an exact readback match is success. Values are never inferred from a successful send alone.
5. Device I/O is serialized, including each write/readback pair. Every browser operation has a 2.5-second deadline; an error, mismatch, or timeout retires the session and attempts to close it. No automatic write retries.

Supported controls: integer X/Y DPI from **100–6400**, and **125 / 500 / 1000 Hz** polling. Firmware may quantize a requested DPI; this is reported as a mismatch rather than pretending it applied exactly. Setting one control does not intentionally change the other. No RGB, firmware flashing, macros, stages, button mapping, driver mode, or factory reset commands exist in the transport.

DPI writes follow OpenRazer's `VARSTORE=1` argument. They may affect device-stored state; do **not** assume a temporary preview or guaranteed persistence across unplugging. Polling has no storage argument in this command. Physical persistence needs testing. Record the original values first.

## Browser limitations — not OS-independent magic

WebHID needs a supported browser, a secure context, user permission, and operating-system access to the HID interface. Chrome/Edge desktop is the intended environment; do not assume Safari, Firefox, mobile browsers, or embedded webviews support it. Linux permissions, another application owning the interface, enterprise policy, and browser blocklists may prevent access. A web page cannot fix those conditions.

Chrome blocks reports associated with protected mouse/keyboard top-level collections. **This app never disables those protections, uses experimental security flags, replaces a driver, or falls back to WebUSB.** If the browser rejects the operation, it stops.

There are two narrowly scoped descriptor paths:

- **Advertised vendor report:** exactly one feature report with ID 0, exactly 720 payload bits (90 bytes), under a vendor-defined top-level collection. A report 0 found under a protected mouse/keyboard root is rejected even if a vendor root also advertises it. Numbered or differently sized reports are not substituted.
- **Undeclared Razer channel, experimental:** research in OpenMouse's Razer testing notes describes Razer control report 0 being absent from the descriptor, with a mouse-only interface responding on some devices. For an allowlisted Essential with exactly one Generic Desktop Mouse top-level collection and **no advertised feature reports anywhere**, the app permits only the initial read-only report-0 handshake. The browser still decides whether the report is accessible. Successful, validated reads are required before writes are enabled. This is a compatibility probe, **not proof that the descriptor advertises an accessible channel**, and not a verified Essential hardware result.

No raw HID input listener is registered; the app does not record clicks, movement, or keystrokes. WebHID does not expose a portable USB interface number selector, so a different interface may appear under the same product name. If a selected interface cannot answer, reconnect and choose another matching entry if offered. Do not repeatedly apply settings after an error. A timed-out WebHID promise cannot be canceled by JavaScript: the session remains retired even if the OS completes it later; unplug/replug before retrying if it remains busy.

## Protocol and provenance

Protocol facts were independently researched using `curl` against OpenRazer's raw GitHub sources. Source snapshot: **`477f4d6d3ab7e9deb6310d5bd3742560c5cbe80d`**. The JS implementation is original code based on those wire-format facts, not a copied OpenMouse driver.

| Fact | OpenRazer source |
|---|---|
| IDs `006e` Essential, `0071` White, `0098` 2021 | [razermouse_driver.h](https://github.com/openrazer/openrazer/blob/477f4d6d3ab7e9deb6310d5bd3742560c5cbe80d/driver/razermouse_driver.h#L53-L80) |
| 90-byte report layout, status values | [razercommon.h](https://github.com/openrazer/openrazer/blob/477f4d6d3ab7e9deb6310d5bd3742560c5cbe80d/driver/razercommon.h#L107-L136) |
| HID feature SET/GET, report ID 0, XOR checksum | [razercommon.c](https://github.com/openrazer/openrazer/blob/477f4d6d3ab7e9deb6310d5bd3742560c5cbe80d/driver/razercommon.c#L20-L142) |
| Polling and DPI commands | [razerchromacommon.c](https://github.com/openrazer/openrazer/blob/477f4d6d3ab7e9deb6310d5bd3742560c5cbe80d/driver/razerchromacommon.c#L1083-L1241) |
| Essential transaction ID `ff`, getter storage 0, mouse USB interface 0 | [razermouse_driver.c](https://github.com/openrazer/openrazer/blob/477f4d6d3ab7e9deb6310d5bd3742560c5cbe80d/driver/razermouse_driver.c) (`razer_get_report`, poll-rate and DPI handlers) |
| Essential maximum DPI 6400 | [mouse.py](https://github.com/openrazer/openrazer/blob/477f4d6d3ab7e9deb6310d5bd3742560c5cbe80d/daemon/openrazer_daemon/hardware/mouse.py#L873-L905) (White Edition at L110–129) |

Wire layout: status at byte 0; transaction `ff` at 1; remaining packets at 2–3; protocol 0 at 4; data size at 5; class at 6; command at 7; 80 argument bytes at 8–87; XOR of bytes **2 through 87 inclusive** at 88; reserved 0 at 89. WebHID sends report ID 0 separately; the payload itself is exactly 90 bytes, not a 91-byte prefixed buffer. Unnumbered feature responses must also be exactly 90 bytes; ambiguous framing is rejected.

- DPI get: class `04`, command `85`, size `07`, storage argument `00`.
- DPI set: class `04`, command `05`, size `07`, storage `01`, X and Y as big-endian unsigned 16-bit values, two trailing zeros. OpenRazer's helper currently hardcodes `VARSTORE` even when its caller passes `NOSTORE`; this is deliberately documented rather than silently assuming temporary storage.
- Polling get: class `00`, command `85`, size `01`.
- Polling set: class `00`, command `05`, size `01`; values `08=125`, `02=500`, `01=1000` Hz.

Responses require status `02`, matching transaction/class/command/length/protocol/remaining-packets/reserved fields, correct checksum, and plausible read values. Unlike OpenRazer's driver, this app does **not** accept BUSY as success. It uses a conservative 10 ms pause before reads and between commands rather than the driver's 600 μs Essential wait.

Browser references: [Chrome WebHID guide](https://developer.chrome.com/docs/capabilities/hid), [WebHID specification](https://wicg.github.io/webhid/) (especially protected reports and `receiveFeatureReport` framing), [OpenMouse project](https://github.com/OpenMouse-Project/openmouse) (compatibility research only; its tested models are not proof of Essential support).

## Testing and scope

Tests exercise packet encoding, strict command/value allowlists, malformed and mismatched responses, BUSY/error statuses, descriptor gating, synthetic WebHID handshakes, serialized writes with exact readback, browser rejection, no-op writes/mismatch, open/send/receive deadlines, disconnection during I/O, queue retirement, and the local static server. Browser UI checks and physical hardware validation are separate layers. Never replace a failed hardware exchange with fixture values.

All files are under `apps/razer-control`; no system deployment, USB permissions, NixOS settings, or unrelated working-tree files are modified by this app.

## License and attribution

**GPL-3.0-or-later**; full license in [LICENSE](LICENSE). Distributed without warranty. OpenRazer's protocol research and contributors are credited above; OpenRazer is GPL-2.0-or-later, which permits GPLv3-compatible adaptation. No OpenMouse AGPL implementation has been copied. Anyone distributing modified versions must preserve notices and satisfy the applicable GPL source-distribution requirements. Razer and DeathAdder are their owners' trademarks; this is an unofficial tool, not affiliated with Razer.
