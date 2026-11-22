# Transaction entry viewport stability — November 17, 2026

Deployed under standing budget-only authorization.

- Active system: `/nix/store/1bhw4qa6x5zdkkb5vnrzxzpbdnw3x4k4-nixos-system-cyberspace-26.05.20261031.e3fb79c`
- Package: `/nix/store/vaadsvc7jjkjszyky4r2acwlslwwc988-cyberspace-budget-0.1.0`
- Previous compatible system: `/nix/store/fbs043xl46xb8hpkgx45862gxxh8yy9y-nixos-system-cyberspace-26.05.20261031.e3fb79c`
- Frozen source and private evidence: `/var/lib/hermes/.local/state/budget-deployments/20261117-ios-entry/`

## Change

The transaction form, Payee search and Category search are mutually exclusive panes of one viewport-owned modal, rather than overlapping content-height sheets. Phone panes fill the visible viewport; desktop panes retain a bounded height. Header/search and action areas remain outside the independently scrolling form/results. Existing results stay present during debounced lookups, and loading/empty/error messages do not move the search field. Clear-search space stays reserved, disabled hidden controls cannot steal focus, and long result names wrap with explicit readable text colors.

`attachEntryViewport` writes rounded visual-viewport height/top CSS properties synchronously, coalesces subsequent updates with animation frames and cleans up listeners/frames. It locks background scrolling for the whole entry session, preserves unrelated inline styles and priorities, and adds scrollbar compensation to existing padding. Cleanup unlocks the document before restoring the exact prior scroll with smooth scrolling temporarily disabled. The latter order was independently reproduced as a real Chromium failure (180 → 0 on close), then verified fixed (180 → 180).

Back restores the main form's draft, scroll and focus. Search/amount/opener focus uses `preventScroll`. Category keys are handled once by the dialog owner. Save, exact integer amounts, native payee persistence, append-only ledger behavior and uncertain-save protections are unchanged.

## Independent acceptance

- Local and Nix-packaged suite: **62 files, 330 tests**, zero Svelte errors/warnings; production and content-derived PWA builds passed.
- Existing deployed release reproduced input/header movement; candidate frame-based motion checks passed in Chromium and Linux WebKit, both with normal geometry and a simulated visual viewport shrinking to 480 px with 20 px top offset while the layout viewport stayed 844 px.
- All four synthetic motion runs measured **0 px input/header drift**, retained input focus, restored background scroll and made no financial writes. Reduced-viewport checks additionally verified visible search/Add/Save and main-form scroll restoration across both pickers.
- Reviewed synthetic phone Payee and reduced-viewport entry captures. A white-on-white result-text regression was caught visually, reproduced with a computed-style assertion and corrected before deployment.
- Full real Chromium/Caddy synthetic journey passed: access controls, account creation/reload, category search/clear/keyboard choice, cents-first entry, exact one-expense persistence, native payee reload, dirty cancellation/focus, and overspending/partial/full coverage. Navigation/pane selectors were updated without removing money/security assertions.
- Frozen source differs from the previous deployment only in allowlisted budget component/helper/tests/browser harnesses. No host module or unrelated dirty worktree changes were included. Installed backend output directories compare byte-for-byte equal.
- Flake no-build check and dry activation passed with existing Nix configuration warnings. Only budget service replacement and Caddy reload were proposed.

## Live read-back

Both system profile and `/run/current-system` resolve to the new closure. Budget/Caddy are active; the packaged service has zero automatic restarts, health returns JSON `{"alive":true}`, direct unauthenticated payee lookup remains 401, and the HTTPS index matches the candidate's index exactly.

Fresh Chromium and Linux WebKit contexts exercised real payee search/filter/selection/cancel with all non-read API requests blocked. Live measurements were 121 Chromium frames and 61 WebKit frames, both with **0 px search/header drift**, one active dialog, retained focus, no horizontal overflow, zero page errors and zero financial writes. No private names or financial screenshots were saved to public evidence. Existing ledger projection replay matched before and after activation.

Activation recreated the known group-writable Hermes control-directory mode; removed only group/other write bits and read back mode 2750.

No financial database replacement, migration, backup or transaction submission was performed. Physical iPhone/Safari keyboard, installed-PWA and safe-area behavior are **not** established by desktop mobile emulation, Linux WebKit or the simulated visual viewport. Close all controlled budget windows and reopen to pick up the new PWA release; physical-device confirmation remains necessary.
