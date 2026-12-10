# Summary: Full Card Descriptions, 2-Row Titles, Unclipped Pills & Clickable Author Filter

- **Date:** 2026-12-10
- **Version:** `1.1.1` (`package.json`, `plugin.json`, `package-lock.json`, `ui/src/helpers.js`)
- **Verification:** `npm run build:ui` built `ui/dist/marketplace.html` (`426.08 kB`), and `npm test` passed (`141/141` tests across `38` suites, `Logs/marketplace-test.log`).

## Modified Files
- `ui/src/styles.css`, `ui/src/sidebar.css` — Removed fixed `max-height: 46px` clipping on `.mp-card .mp-pill-row`, removed `.mp-summary` line clamping and `.mp-desc-toggle` rules, enabled 2-line title wrapping on `.mp-card-name`, and styled `.mp-author-btn` and `.mp-author-chip`.
- `ui/marketplace.html`, `ui/src/helpers.js`, `ui/src/render.js`, `ui/src/main.js`, `ui/dist/marketplace.html` — Rendered full card descriptions directly, separated title button from `.mp-card-sub`, made author names clickable (`[data-filter-author]`) with an active `#active-author-row` clear chip, and ran `clampCardPillRows` after fonts load.
- `tests/v2-hydration-and-ui.test.mjs`, `tests/config-normalization-and-version.test.mjs` — Updated version consistency to `1.1.1` and added assertions for full descriptions, clickable author filtering, and active author styling.
- `package.json`, `plugin.json`, `package-lock.json`, `CHANGELOG.md` — Bumped version to `1.1.1` and documented changes.
