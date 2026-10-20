# Overtone

A private, browser-local guitar tuner for Cyberspace. Svelte + TypeScript, AudioWorklet capture, worker-side pitch estimation, and optional WebGPU FFT computation. The server only serves static assets: microphone audio is not uploaded, stored, or recorded.

## Development

From this directory, with Node 22/npm available:

```sh
npm ci
npm run dev
npm run check
npm test
npm run build
npm run test:e2e
```

On this Nix host, prefix commands with `nix shell nixpkgs#nodejs_22 --command`. For E2E tests use a Nix Chromium executable through `CHROMIUM_PATH`, or install the matching Playwright browser in a supported development environment. Tests use the built application on loopback port 4173.

Localhost is a browser secure-context exception. A phone visiting an HTTP LAN IP is not: use the homelab's trusted HTTPS hostname for real microphone testing. Start tuning must be triggered by a user gesture. If a browser denies microphone permission, enable it in that site's settings before retrying. OS microphone permissions also apply.

## Architecture

- `src/audio/`: microphone lifecycle, worklet capture, bounded transfer channel, worker analysis.
- `src/dsp/`: tuning math, CPU FFT, WGSL GPU FFT, backend selection, fundamental estimation.
- `src/state/`: preference validation and tuner state.
- `src/components/`, `src/styles/`, `src/render/`: instrument display and live visualization.
- `tests/unit/`: deterministic signal fixtures and lifecycle/logic tests.
- `tests/e2e/`, `tests/browser/`: browser interface/audio and GPU verification.

The visiting device performs the computation, not Cyberspace's GPU. GPU availability is detected at runtime. Auto mode may choose CPU if GPU transfer/readback overhead is worse; CPU mode is a fully supported path, not a degraded tuner. GPU failures must fall back rather than stop tuning. Check the diagnostics in settings for the actual selected backend.

Pitch estimation uses periodicity and spectral information, not the largest FFT bin alone. This is a **single-note tuner**: pluck one string and damp the others. Avoid clipping and loud background audio. Browser and device audio processing may still affect input even when enhancement controls are requested off. Bluetooth routing can add latency.

## Privacy and persistence

Only settings are saved locally. No accounts, analytics, runtime CDNs, audio backend, telemetry, or recording. Stop releases microphone tracks. Backgrounding the page stops/suspends the tuning session; resume explicitly. Microphone selection is available only when the browser exposes devices.

## Scope

Standard tuning, Drop D, half-step down, DADGAD, and chromatic mode; manual string targeting; adjustable A4 reference. The animated interface reacts to real analysis. No polyphonic tuning, reference tones, metronome, or offline service worker in this release.

See `docs/deployment.md` for Nix/Caddy integration and human-approved activation. See `docs/validation.md` for measured verification and remaining release checks. Performance targets in the implementation plan are not guarantees of performance on untested devices.
