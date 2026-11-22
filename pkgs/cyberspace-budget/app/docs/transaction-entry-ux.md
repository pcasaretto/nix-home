# Transaction entry UX handoff

## Implemented in this iteration

- A persistent “＋ Transaction” action on Budget, Activity, Accounts, and Reports; it is hidden in Settings and focused workflows. On phones it sits above the fixed bottom navigation and safe area, with extra bottom content padding.
- The action routes into the mounted Activity workflow and opens an accessible modal sheet. Desktop uses a centered dialog; phone layout anchors at the bottom. Amount is first, using the native decimal input; Spending/Income toggles precede account/category/date selectors. The sheet header has one “Close transaction entry” action and a compact Save button (visible label “Save”, accessible name “Save transaction”). No main Cancel action or footer Save appears at any width.
- Only non-tracking accounts are selectable. An account is preselected when the caller supplies one or there is exactly one eligible account; otherwise the user must select one. Income uses existing supported account/event handling.
- The entry sheet has an explicit dirty-draft discard confirmation from Close transaction entry; Keep editing preserves the draft, scroll position, and focus. Picker Back/Escape preserves the entry draft and scroll.
- Browser harnesses cover simulated visualViewport keyboard geometry and short-sheet scrolling, including header Save visibility, invalid-field reveal/focus on save, picker geometry, and background-scroll restoration. Browser/device coverage is synthetic; no physical iOS validation.
- No dummy payee, memo, photo, or flag controls are shown. The current append-only unified transaction event contract does not persist user-entered payee/memo on native entries; extending that contract would require a separate append-only metadata event with API/domain/tests, so those fields are deliberately omitted here.
- Existing uncertain-save/review-required logic remains in the App save boundary; integer minor-unit conversion is retained.

## Historical verification record

- The figures and failures below describe a prior iteration; they are not current verification of the header Save/Close UX.
- Baseline before that iteration: project reported 305 tests; not independently rerun before implementation.
- That iteration's first full test run: 301 passed, 4 failed (three Activity tests still invoked the removed in-component Add transaction button; one component test update was incomplete).
- `npm run check`, `npm run build`, and browser/screenshot acceptance were not run during that iteration.
- That iteration listed discard confirmation, origin scroll/focus preservation, and visualViewport geometry as unimplemented; those claims are superseded by the current implemented-behavior section above. No physical iOS validation.
- No backend or live financial data was changed; no activation/deployment performed during that earlier iteration.
