# Budget worksheet visual-reference handoff

Scope: `src/BudgetCategories.svelte` and the new `tests/ui/budget-worksheet.test.ts`. No App, Activity, Accounts, backend, or shared stylesheet edits. The budget component remains mounted through its existing App route and props.

## Implementation

- Replaced card-like category presentation with full-width white rows and warm off-white group rows, thin separators, aligned exact two-decimal Available values, and distinct restrained positive / negative / neutral badges.
- Added keyboard-operable collapsible controls for actual metadata groups, plus Other for ungrouped/unresolved envelope entries. Group available subtotals sum the rendered category availability values.
- Added “Current budget” so the all-time projection is not mistaken for a month. No Assigned column or invented monthly figures.
- Added one issue button only when an actual category envelope has negative available; it opens the existing Assign action for the first overspent category, or its group of overspending categories when multiple exist. Each row's accessible label also describes Available / Overspent semantically.
- Added synthetic-data component tests for default-expanded/collapsible groups, status labels, overspending visibility, and the absence of a fake Assigned column.
- All budget-specific CSS remains component-scoped because App.svelte contains competing global inline styles. Its existing narrow-screen main wrapper has 16px gutters; the category list deliberately extends to those edges without causing document overflow.

## Browser evidence

Synthetic fixtures only; no reference-image financial data copied. Chromium screenshots:

- `docs/screenshots/budget-worksheet-390.png`
- `docs/screenshots/budget-worksheet-1440.png`

Captured with `scripts/browser-budget-worksheet.mjs`. At 390×844: document width 390 equals viewport width, last category row bottom is y=645.4 and fixed navigation begins at y=781, so no overlap; 100px bottom padding remains. At 1440×900: document width equals viewport width. No browser page errors. Visual review confirmed the full-width worksheet, readable wrapped category name, row amount alignment, semantic status color treatment, and available bottom clearance. The smoke harness renders the component with the existing four-item fixed mobile navigation and shell spacing; it does not claim to exercise financial API writes.

## Verification and integration note

- RED/GREEN: the dedicated tests first failed on absent collapsible group buttons, status labels, and overspending action; after implementation, `npm test -- --run tests/ui/budget-worksheet.test.ts` passes 5/5.
- `npm run build` passes (Vite, PWA checks, API TypeScript build).
- `npm test` currently reports 293 passing and 1 failing. The failure is in Worker A-owned `tests/ui/app.test.ts`, test “shows balances, envelope, reserve and liabilities independently”: it finds two headings named “Assign money” because it uses a non-level-specific query. No edits made to that file.
- `npm run check` is blocked by Worker B-owned `src/AccountsHub.svelte`: three “Cannot find name 'operation'” diagnostics at current lines 27, 58, and 60. No edits made there.
- No deployment, live financial writes, or external-system changes performed.
