# Plan: Fix Card Dropdown Clipping & Sync Recommended Ranking

**Date:** 2026-12-28

## Goal
1. Fix the split-button dropdown menu (`.mp-split-menu`) getting clipped at the bottom edge of `.mp-card` elements.
2. Match the marketplace's default **Recommended** plugin ordering to `antigravity-plugin-registry`'s live `M1_exp_s45` ranking formula instead of sorting by stale pre-computed `p.score` values from `index-v2.json`.

## Root Causes
1. **Dropdown Clipping:** `.mp-card` in `ui/src/styles.css` uses `content-visibility: auto;`, which implicitly applies `contain: layout style paint;`. When a card's `.mp-split-menu` (`position: absolute; top: calc(100% + 4px)`) opens, it is clipped horizontally at the card's bottom border/padding edge and can be painted behind sibling cards.
2. **Ranking Mismatch:** `getFilteredPlugins()` in `ui/src/helpers.js` sorts default/Recommended results by stored `p.score` from `index-v2.json`. However, `antigravity-plugin-registry` recomputes scores live via `computeDefaultScore()` (`M1_exp_s45` model) in `site/ranking.js`, so incrementally crawled entries with legacy stored `score` values (e.g., `27painter/dsh-sw-cad` stored `58.87` vs live `47.82`, `Yawanaika/agy-market` stored `56.73` vs live `40.08`) rank far higher in the marketplace than on the registry site.

## Implementation Steps
1. **Dropdown Clipping (`ui/src/render.js`, `ui/src/sidebar.css`):**
   - In `renderCard()`, add `has-open-menu` to `<article class="mp-card">` whenever `state.openActionMenuId === p.id && menuItems.length > 0`.
   - In `ui/src/sidebar.css`, add `.mp-card.has-open-menu` with `content-visibility: visible; position: relative; z-index: 8;` so the open dropdown escapes card paint containment and floats above sibling cards while staying below `.mp-header` (`z-index: 10`), `.mp-backdrop` (`z-index: 40`), and `.mp-drawer` (`z-index: 50`).
2. **Recommended Ranking Sync (`ui/src/ranking.js`, `ui/src/helpers.js`):**
   - Add `ui/src/ranking.js` implementing the exact `M1_exp_s45` `computeDefaultScore()` and `sortPluginsRecommended()` logic (self-contained, no registry repo references).
   - Update `getFilteredPlugins()` in `ui/src/helpers.js` to call `sortPluginsRecommended(items)` when `!state.sort || state.sort === "default"`.
3. **Tests & UI Build:**
   - Update `tests/ui-card-actions.test.mjs` to assert `has-open-menu` is set only when the split menu is open.
   - Update `tests/v2-hydration-and-ui.test.mjs` to cover live `M1_exp_s45` score ranking overriding stale `p.score` values, missing findings penalty, `hasRelease` bonus, and security capability/tier multipliers.
   - Run `npm run build:ui` to regenerate `ui/dist/marketplace.html`.
   - Note: `ui/src/styles.css` is untouched; all new modules and edited files remain under the 500-line ceiling.

## Edge Cases
- Open dropdown on a card with `content-visibility: auto` on neighboring cards: `z-index: 8` beats sibling cards' `z-index: auto` stacking contexts.
- Open dropdown scrolled under sticky header: `z-index: 8` stays cleanly beneath `.mp-header` (`z-index: 10`).
- Open dropdown when `menuItems.length === 0`: `has-open-menu` is NOT added.
- Missing `findingCounts`, non-finite counts, or legacy entries lacking `hasRelease`: handled identically to the registry formula.
- Self-marketplace plugin remains excluded by `isSelfMarketplacePlugin()`.

## Verification Strategy
- Run `npm run build:ui` and `npm test` (writing output to `Logs/test-results.log`).
- Compare top 20 Recommended plugin IDs produced by `ui/src/ranking.js` against `C:\GitHub\antigravity-plugin-registry\site\ranking.js` on the live `origin/registry-data:public/index-v2.json` catalog (excluding `Domush/antigravity-community-marketplace`).
- Verify `ui/dist/marketplace.html` contains `has-open-menu` and `content-visibility:visible`.
