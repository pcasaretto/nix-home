# Floating transaction entry deployment

Deployed November 16, 2026 with explicit user approval. Budget-only frozen source: /var/lib/hermes/.local/state/budget-deployments/20261116-transaction/source.

Active closure: /nix/store/22yv1iqq72nla275bpg7m5ccn5xk19a0-nixos-system-cyberspace-26.05.20261031.e3fb79c
Previous payee release/rollback: /nix/store/ia2g01wr1x8f1g2ym9zfg0qxb5pn9mqi-nixos-system-cyberspace-26.05.20261031.e3fb79c

Floating Transaction action opens amount-first modal over original destination; contextual eligible account preselection, dirty cancellation, focus restoration, sticky actions. No unsupported payee/memo inputs. No data migration or financial verification writes.

Independent full source check: 306 tests, zero Svelte warnings/errors, production/PWA build. Actual synthetic private-access browser checks passed save2500/account97500/category7500, Budget origin, cancellation, reduced viewport and desktop/mobile sheet screenshots. Initial live check exposed missing global FAB account-context propagation; patched explicit AccountsHub callback and repeated full checks/package build/activation. Final live read-only Chromium verified Budget origin, account preselection, cancel, no overflow/page errors, zero financial writes. Evidence: deployment directory verification.json and verify-live.mjs. Physical iOS keyboard behavior not independently verified. Only budget service restart and Caddy reload; unrelated worktree changes excluded.
