# Hardware validation checklist

Status: **not hardware-verified**. Automated fixtures validate software behavior, not an attached Razer device.

1. Connect the wired DeathAdder Essential to the computer running the browser. Close Synapse and other mouse configurators to avoid competing commands.
2. Open the standalone HTML in desktop Chrome/Edge, or serve the source app on HTTPS/localhost. A browser on a phone or another computer cannot configure the mouse attached to your desktop.
3. Choose **Connect** and grant access only to the Essential. If multiple interfaces are offered, follow the app's diagnostic message; do not disable browser security protections.
4. Record the USB product ID, OS/browser version, and exact diagnostic text. Supported identity allowlist: `1532:006e`, `1532:0071`, `1532:0098`. This is a protocol target list, not a claim that all revisions have been tested.
5. Before changing anything, record the DPI for both axes and polling rate returned by the mouse.
6. Apply a modest DPI change. Confirm the app reports a matching readback and that pointer sensitivity changes. Restore the original setting and verify again.
7. Apply each polling choice you want to use (125 / 500 / 1000 Hz), confirm readback, and restore your preferred rate. Reported configuration is not a measurement of actual USB event frequency.
8. Disconnect/reconnect through the app and confirm settings are read anew. Optionally unplug/replug the mouse to check persistence; the app does not promise persistence across power loss.
9. Unplug the mouse while the panel is open. Controls must become unavailable, and no setting may be reported as successfully applied after an interrupted command.

## If access fails

A browser-only app cannot universally work around OS hidraw permissions, another program holding the interface, or Chromium's protected-report restrictions. Do not replace system drivers or disable browser protections to make this test pass. Capture the error first; use it to distinguish a permission issue, unsupported interface, or protocol mismatch.

Successful simulated browser tests must never be recorded here as successful hardware tests.
