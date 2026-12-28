# Summary: Fix Card Dropdown Clipping & Sync Recommended Ranking

**Date:** 2026-12-28

## Created Files
- `ui/src/ranking.js` — Self-contained implementation of the registry's `M1_exp_s45` `computeDefaultScore()` and `sortPluginsRecommended()` functions (124 lines).
- `.artifacts/2026-12-28_dropdown-clip-and-ranking-sync.md` — Implementation plan artifact.
- `.artifacts/2026-12-28_dropdown-clip-and-ranking-sync-summary.md` — This summary artifact.

## Modified Files
- `ui/src/render.js` — Adds `has-open-menu` to `<article class="mp-card">` when the card's split action menu is open (`state.openActionMenuId === p.id && menuItems.length > 0`) (475 lines).
- `ui/src/sidebar.css` — Adds `.mp-card.has-open-menu` (`content-visibility: visible; position: relative; z-index: 8;`) so open split-button dropdowns are no longer clipped by `content-visibility: auto`'s implicit paint containment and float above sibling cards while staying beneath `.mp-header` (`z-index: 10`), `.mp-backdrop` (`z-index: 40`), and `.mp-drawer` (`z-index: 50`) (465 lines).
- `ui/src/helpers.js` — Updated `getFilteredPlugins()` to call `sortPluginsRecommended(items)` for the default **Recommended** sort instead of relying on stale pre-computed `p.score` values from `index-v2.json`; bumped `clientVersion` to `"1.1.5"` (478 lines).
- `tests/ui-card-actions.test.mjs` — Added assertions verifying `has-open-menu` is added only when the split menu is open (198 lines).
- `tests/v2-hydration-and-ui.test.mjs` — Updated default/author-filter ordering assertions and added direct tests for `computeDefaultScore()` and `sortPluginsRecommended()` overriding stale `score` fields (387 lines).
- `package.json`, `plugin.json`, `package-lock.json`, `tests/config-normalization-and-version.test.mjs` — Bumped release version to `1.1.5`.
- `CHANGELOG.md`, `README.md` — Documented the `1.1.5` improvements in end-user-friendly language.
- `ui/dist/marketplace.html` — Rebuilt single-file UI bundle (`472.66 kB`).

## Verification
- `npm run build:ui`: succeeded (`dist/marketplace.html` `472.66 kB`, verified containing `has-open-menu`, `content-visibility:visible`, and `z-index:8`).
- Registry parity check against live `origin/registry-data:public/index-v2.json` (**1,069** non-self plugins): **0 mismatches** between `ui/src/ranking.js` and `C:\GitHub\antigravity-plugin-registry\site\ranking.js`.
  - Top 10 Marketplace Recommended: `Domush/antigravity-plugin-suggest-next-steps`, `Domush/antigravity-plugin-context-mode`, `Domush/antigravity-plugin-agent-team`, `Lnnnnnnl/swarm-l`, `vbc-official/vn-corporate-tax`, `Yawanaika/agy-dbtool`, `Domush/antigravity-plugin-video-creation-toolkit`, `Guitarmaniac24/getabrain-mcp-server`, `Domush/antigravity-plugin-token-tracker`, `roundpilot/superpowers-antigravity`.
- `npm test` (logged to `Logs/test-results.log`): **146/146 tests passing** across 41 suites, 0 failures, 0 skipped.
  - Note: pre-existing `tests/shutdown-swap-hook.test.mjs:167` timed out once under load before passing cleanly in the full `npm test` run.
- Live browser visual verification against `http://127.0.0.1:8981` (1,083 verified plugins):
  - Confirmed the open `Uninstall (Global)` split-button dropdown on **Next Steps Suggester** extends cleanly past the bottom of the card and floats above **Autonomous Agent Team** with zero clipping or stacking overlap.
  - Confirmed the top 12 **Recommended** plugin order matches the public web registry (excluding the self-marketplace plugin).
- Line ceiling check: all newly created and modified source/test files remain under 500 lines (`ui/src/styles.css` was not modified).
