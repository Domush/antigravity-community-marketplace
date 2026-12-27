# Plan: Everything Antigravity YouTube Branding & Official Plugin Frame Style

**Date:** 2026-12-27

## Goal
Bring the **Everything Antigravity** YouTube channel branding and the **Official `@EverythingAntigravity` plugin** card frame/ribbon style from `antigravity-plugin-registry` into the companion `antigravity-community-marketplace` sidebar plugin (`ui/`).

## Implementation Steps
1. **Asset Optimization (`ui/assets/everything-antigravity-logo.png`)**
   - Resize the 512x512 logo to a crisp 96x96 optimized PNG so `vite-plugin-singlefile` embeds it cleanly into `ui/dist/marketplace.html` with minimal bundle growth.
2. **Branding Constants & Official Author Helper (`ui/src/helpers.js`, `ui/src/security-meta.js`)**
   - Add `OFFICIAL_OWNER = "Domush"`, `EVERYTHING_ANTIGRAVITY_YOUTUBE_URL = "https://www.youtube.com/@EverythingAntigravity"`, and `isEverythingAntigravityPlugin(plugin)`.
   - Add `telemetry_tracking` label, description, and critical-card entry in `ui/src/security-meta.js` so cards stay aligned with registry scanner v1.5.0.
3. **Header YouTube Branding & Non-Sticky Channel Banner (`ui/marketplace.html`, `ui/src/styles.css`, `ui/src/sidebar.css`, `ui/src/main.js`)**
   - Add a compact `A product of Everything Antigravity` clickable pill in the header title area using the optimized logo.
   - Add a compact **YouTube** button in `mp-header-actions` next to **Check Updates**.
   - Add a sleek non-sticky `@EverythingAntigravity` YouTube callout banner directly between `</header>` and `<main id="plugin-grid">` so it scrolls away cleanly on narrow sidebars without consuming sticky vertical space.
   - Delegate `data-open-url` clicks on `.mp-header` and `.mp-channel-banner` in `ui/src/main.js` so external links open safely via `bridge.openExternal`.
4. **Official Frame & Flush Top Ribbon (`ui/src/render.js`, `ui/src/styles.css`)**
   - Apply `.mp-card-official` (subtle `#38b6ff` cyan-tinted border and gradient) and render a flush rounded-top `#38b6ff` `.mp-card-official-bar` ribbon containing `Official @EverythingAntigravity plugin` (single-line, `white-space: nowrap; overflow: hidden; text-overflow: ellipsis;`) on every catalog card owned by `Domush`.
5. **Docs, Tests & Verification**
   - Add tests verifying `isEverythingAntigravityPlugin`, official ribbon/frame rendering (and exclusion on non-Domush / manual-only cards), YouTube branding markup in `ui/marketplace.html`, and `telemetry_tracking` label.
   - Update `CHANGELOG.md` and `README.md` with end-user friendly wording.
   - Run `npm run build:ui` and `npm test` (logs saved to `Logs/`), inspect the built single-file `ui/dist/marketplace.html` in a local browser preview at sidebar width (~400px) and desktop width (~1000px).
