# Plan: Full Card Descriptions, Unclipped 2-Row Pills & Clickable Author Filter

- **Date:** 2026-12-10
- **Status:** In Progress

## Goal
1. Remove the tight `max-height: 46px` clip on `.mp-card .mp-pill-row` so row 2 pills never get sliced, relying cleanly on `clampCardPillRows`.
2. Display full card descriptions without line-clamping or a "Read more" toggle.
3. Make the author name on each card clickable to filter plugins by that exact author, with a clearable active indicator.

## Steps
1. Update `ui/src/styles.css`, `ui/src/sidebar.css`, `ui/src/helpers.js`, `ui/src/render.js`, and `ui/src/main.js`.
2. Update `tests/v2-hydration-and-ui.test.mjs` and `tests/config-normalization-and-version.test.mjs`.
3. Bump version to `1.1.1` (`package.json`, `plugin.json`, `package-lock.json`, `ui/src/helpers.js`), rebuild `ui/dist/marketplace.html`, update `CHANGELOG.md`, and run `npm test`.
