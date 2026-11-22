# PWA handoff

The production Vite build emits `dist-web/sw.js` from `pwa-worker.js`; its shell URL list and cache namespace are generated from the actual `dist-web` output. The build verifier checks the exact HTML digest, emitted asset list, manifest references, and PNG signatures. Static shell caching is allowlisted; `/api` requests are bypassed, and no runtime financial response is cached. Cache entries are write-once. The worker does not call `skipWaiting`, `clients.claim`, or cache deletion.

When a new worker has cached its shell, it notifies existing clients that an update is available; it remains waiting under the browser's standard lifecycle until old controlled tabs close. The app advises the user to save/sync, then close and reopen. The optional reload button is disabled when this tab reports a pending operation or is busy. This is not a comprehensive cross-tab pending-work guarantee; users must check other tabs/devices themselves.

Registration is production-only and reports secure-context, unsupported-browser, and registration errors. No actual iOS installation, Safari lifecycle, offline, or device validation has been performed. Physical iPhone checks remain a release task; browser tests/build checks do not establish iOS behavior.

The manifest uses real PNG 192x192 and 512x512 icons and an Apple touch icon. This wiring does not promise background sync, cross-device coordination, at-rest encryption, or protection against browser storage eviction.
