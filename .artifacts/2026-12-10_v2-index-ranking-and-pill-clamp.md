# Plan: Support Registry `index-v2.json`, Weighted Default Sort, `On npm` Filter & 2-Row/6-Pill Cards

- **Date:** 2026-12-10
- **Status:** In Progress (Approved by User)

## Goal

Update `antigravity-community-marketplace` (`v1.1.0`) to consume the slim signed `index-v2.json` registry catalog, hydrate full release/provenance/capability metadata from ETag-cached `plugins/<owner>/<repo>.json` detail shards, switch default sorting to the registry's weighted `default` (`Recommended`) ranking, add the `On npm` boolean filter, and expand card pills from 3 to up to 6 clamped cleanly to 2 rows.

## Implementation Steps

1. **Server Catalog & Detail Hydration (`server/lib/catalog.mjs`, `server/lib/service.mjs`, `server/lib/self-update.mjs`, `server/lib/self-filter.mjs`, `server/index.mjs`):**
   - Switch `RegistryCatalog` index fetch and signature verification from `index.json` to `index-v2.json` (`index-v2.json.sig`).
   - Add `hydratePluginEntry(pluginEntry, detail)` so `installPlugin`, `stageSelfUpdate`, `getPluginDetail`, and installed-plugin checks in `getBootstrap` / `checkUpdates` obtain full `release` (`sha`, `tarballUrl`, `contentTreeSha256`, `ref`), `repoUrl`, `license`, `minAppVersion`, and full `security.capabilities` from ETag-cached detail files.
   - Derive `repoUrl` fallback from `id` in `self-filter.mjs`.
2. **UI Controls, Ranking, Filter & 2-Row Pill Clamp (`ui/marketplace.html`, `ui/src/main.js`, `ui/src/helpers.js`, `ui/src/render.js`, `ui/src/drawer.js`, `ui/src/drawer-sections.js`, `ui/src/styles.css`):**
   - Set `default` (`Sort: Recommended`) as the default sort order using `p.score` (with stars/name tie-breakers).
   - Add `On npm` (`chk-npm-only`) filter chip in `#filter-drawer` synced with `state.npmOnly` and active filter count.
   - Read `release`, `repoUrl`, and `license` from `detail` first (with `summary` fallback) inside the slide-over drawer.
   - Expand card pills up to 6 total pills and clamp `.mp-pill-row` to 2 rows via CSS + `clampCardPillRows` on render and resize.
3. **Version Bump, Build, Docs & Tests:**
   - Bump `package.json`, `plugin.json`, and `ui/src/helpers.js` `clientVersion` to `1.1.0`.
   - Rebuild `ui/dist/marketplace.html`, update `README.md` and `CHANGELOG.md`, and run `npm test`.
