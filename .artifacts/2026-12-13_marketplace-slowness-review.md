# Marketplace Data Fetch & Population Slowness Review

**Date:** 2026-12-13  
**Target Version:** `1.1.1`  
**Scope:** Backend catalog fetch/hydration (`server/lib/catalog.mjs`, `server/lib/hydrate.mjs`, `server/lib/service.mjs`), local plugin scanner (`server/lib/scanner-local.mjs`, `server/lib/tarball.mjs`), and frontend bridge/rendering (`ui/src/actions.js`, `ui/src/bridge.js`, `ui/src/render.js`, `ui/src/helpers.js`).

---

## Executive Summary

Opening or refreshing the marketplace suffers from multiple compounding bottlenecks across the backend and UI that add up to **15–25+ seconds of backend work** plus heavy main-thread UI layout blocking across **743 catalog plugins**:

1. **Local plugin tree-hashing scans entire `.venv` / `node_modules` trees on every request (~5.3–5.5s per scan, repeated twice on Check Updates).**
2. **Blocking synchronous network fetches on 5-minute TTL expiry (`~4.2–10.3s` for `index-v2.json` + `~4.1s` for installed plugin detail shards).**
3. **Sequential duplicate tool calls (`mp_check_updates` followed immediately by `mp_get_bootstrap`, and `open_marketplace` `getSummary` followed by `mp_get_bootstrap`).**
4. **Rendering all 743 DOM cards at once with interleaved layout reads/writes (`item.offsetTop` + `item.hidden = true`) in `clampCardPillRows()`, causing forced synchronous layout thrashing on every render/keystroke.**

---

## Concrete Findings & Empirical Measurements

Measurements below were recorded against the live local environment (`743` plugins in `index-v2.json`, `6` detected global plugin directories, `597,485`-byte `mp_get_bootstrap` payload):

### 1. Unmanaged Plugin Hashing Walks `.venv` / `node_modules` (`5,317.6 ms` / `5,463 ms`)
- **Files:** `server/lib/scanner-local.mjs` (`scanScopeDirectory`, lines 228–328; `scanInstalledPlugins`, lines 330–361) and `server/lib/tarball.mjs` (`collectRelativeFiles`, lines 16–33; `computeContentTreeSha256`, lines 35–52).
- **Root Cause:**
  - When a local plugin folder has no `lockfile.json` entry (`!lockRecord`), `scanScopeDirectory` (lines 280–281) immediately calls `computeContentTreeSha256(pluginDir, { excludeDotGit: true })` *before* checking `.git/config` or `manifest.repository`.
  - `computeContentTreeSha256` only skips `.git`; it recursively traverses `.venv`, `node_modules`, build caches, etc., and reads every file sequentially (`await fs.readFile(...)`).
  - Locally, the unmanaged `video-creation-toolkit` folder contains **17,923 files** (`17,708` inside `.venv`, `22` inside `node_modules`), taking **`5,317.6 ms`** just to hash (`5,463 ms` total for `scanInstalledPlugins`).
  - Furthermore, `scanInstalledPlugins` scans the 4 scope directories (`globalActive`, `globalDisabled`, `projectActive`, `projectDisabled`) sequentially, and `scanScopeDirectory` loops over plugin folders sequentially.
  - Because `scanInstalledPlugins` is not cached across requests, **every** `mp_get_bootstrap`, `mp_check_updates`, `open_marketplace`, and `mp_get_plugin_detail` call pays this ~5.3s disk-hashing penalty. Even with warm HTTP caches, `service.getBootstrap()` still took **`5,254.7 ms`** (run 1) and **`5,263.8 ms`** (run 2).

### 2. Blocking Network Revalidation on Short 5-Minute TTL (`10,254.9 ms` cold / `4,150.7 ms` index 200)
- **Files:** `server/lib/catalog.mjs` (`SOFT_TTL_MS` line 6; `fetchSignedJson`, lines 236–351) and `server/lib/service.mjs` (`getBootstrap`, lines 116–123).
- **Root Cause:**
  - `SOFT_TTL_MS` is `5 * 60 * 1000` (5 minutes). When expired, `mp_get_bootstrap` blocks the UI until `catalog.getIndex({ force: false })` and `catalog.getDenylist({ force: false })` finish network revalidation.
  - `index-v2.json` is `607,359` bytes (`743` plugins). On a cold/cache-miss 200 response from `domush.github.io`, `fetch` headers alone took **`4,150.7 ms`** (`getIndex({ force: true })` took **`4,215.3 ms`**; cold/expired `getIndex({ force: false })` in the initial profile took **`10,254.9 ms`**), vs. `26.6–32.2 ms` on a warm `304`.
  - When `index-v2.json` returns `200`, `fetchSignedJson` (line 293) then issues a **sequential** request for `index-v2.json.sig` with `Cache-Control: no-cache` instead of fetching in parallel or only when missing/changed.
  - `saveMetaEntry` (lines 179–185) acquires the `"etags"` queue and re-reads/rewrites `etags.json` once per entry.

### 3. `hydrateCatalogForInstalled` Triggers Per-Plugin Detail Network Fetches (`4,115.2 ms`)
- **Files:** `server/lib/hydrate.mjs` (`hydrateCatalogEntriesById`, lines 47–69; `hydrateCatalogForInstalled`, lines 89–97) and `server/lib/catalog.mjs` (`getPluginDetail`, lines 379–431).
- **Root Cause:**
  - Slim `index-v2.json` omits `release` (`sha`, `tarballUrl`, `contentTreeSha256`) for **all 743 of 743 plugins**.
  - `hydrateCatalogEntriesById` skips `getPluginDetail` only if `p.release?.sha && p.release?.tarballUrl && p.release?.contentTreeSha256` are present—so it **always** calls `catalog.getPluginDetail(p, { force: false })` for every installed plugin.
  - Whenever the 5-minute `SOFT_TTL_MS` expires, `getBootstrap` / `getSummary` / `checkUpdates` waits for `N` HTTPS detail requests (`4,115.2 ms` measured in the initial profile), each separately updating `etags.json`.

### 4. Duplicate Sequential Calls Across UI & MCP Entrypoints
- **Files:** `ui/src/actions.js` (`loadBootstrap`, lines 10–53) and `server/lib/service.mjs` (`getSummary`, lines 93–114; `getBootstrap`, lines 116–156; `checkUpdates`, lines 158–180).
- **Root Cause:**
  - Clicking **Check Updates** runs `loadBootstrap(true)`, which awaits `mp_check_updates` and then immediately awaits `mp_get_bootstrap` sequentially (`actions.js` lines 18–23). Both run `scanInstalledPlugins`, `hydrateForInstalled`, and `filterSelfFromCatalogIndex`—doubling local scan time (~10.5s).
  - Opening via MCP runs `open_marketplace` -> `getSummary` (fetch/scan/hydrate), and then UI mount immediately calls `mp_get_bootstrap` (scan/hydrate again).

### 5. UI Renders All 743 Cards at Once + Layout Thrashing in `clampCardPillRows`
- **Files:** `ui/src/render.js` (`clampCardPillRows`, lines 158–181; `renderCard`, lines 183–313; `render`, lines 347–378), `ui/src/helpers.js` (`getPluginIconUrl`, lines 97–106; `getFilteredPlugins`, lines 371–464), `ui/src/bridge.js` (`readInitialWorkspaceUrisWithTimeout`, lines 9, 34–63).
- **Root Cause:**
  - `render()` builds HTML for all **743 cards** at once (`filtered.map(renderCard).join("")`), inserting ~10k+ DOM elements and 743 GitHub avatar `<img>` URLs (`https://github.com/<owner>.png?size=64`, each an external 302 redirect).
  - **`clampCardPillRows(grid)` (lines 158–181) causes `O(N²)` forced synchronous layout thrashing:** inside the loop over all 743 `.mp-card .mp-pill-row` containers, it reads `item.offsetTop` and immediately writes `item.hidden = true` when a card exceeds 2 pill rows. Each write invalidates layout for subsequent cards, forcing hundreds of full-document CSS Grid reflows synchronously during `render()` (including on every search keystroke, filter change, tab switch, `resize`, and `document.fonts.ready`).
  - `renderCard` also reconstructs `new Set(state.prefs.favorites)` / `new Set(state.prefs.hidden)` and linearly scans `state.installed` and `state.pendingUpdates` 743 times per render.
  - `bridge.js` waits up to `1,500 ms` (`WORKSPACE_INIT_TIMEOUT_MS`) if `window.sidecar?.getWorkspaceUris()` stalls during boot.

---

## Recommended Next Steps

1. **Fix Local Scanner & Tree Hashing (`server/lib/scanner-local.mjs`, `server/lib/tarball.mjs`):**
   - Check Tier 2 (`detectOriginRepoId` from `.git/config` and `manifest.repository`) **before** falling back to `computeContentTreeSha256`, or skip `computeContentTreeSha256` when `.git` / `.venv` / `node_modules` exist (or exclude runtime/VCS/build dirs such as `node_modules`, `.venv`, `venv`, `__pycache__`, `.pytest_cache`, `dist`, `build` when scanning unmanaged installs, plus enforce a fast file-count bailout).
   - Note: keep strict `computeContentTreeSha256(stageDir)` (without exclusions) for tarball extraction verification (`tarball.mjs:157`) and pending-update verification (`pending-updates.mjs:90`), since those operate on clean extracted archives before `npm install`.
   - Parallelize `scanScopeDirectory` across scopes and plugin entries with `Promise.all`, and cache scan results in-memory with a short TTL / directory-mtime check (invalidated on install/uninstall/toggle).
2. **Eliminate Blocking Network & Duplicate Calls (`server/lib/catalog.mjs`, `server/lib/hydrate.mjs`, `server/lib/service.mjs`, `ui/src/actions.js`):**
   - Implement **stale-while-revalidate** (or longer soft TTL + instant cached bootstrap with background refresh notification) when verified cache exists on disk so `mp_get_bootstrap` returns immediately (`<100 ms`) instead of blocking on GitHub Pages latency.
   - Fetch `.sig` in parallel or avoid blocking when `index-v2.json` ETag matches; batch `etags.json` metadata writes instead of rewriting the whole file per plugin detail shard.
   - During `getBootstrap`, avoid blocking on `getPluginDetail` for installed plugins if detail shards are already cached (serve stale verified detail + revalidate in background) or include lightweight `release.sha` in `index-v2.json` upstream so update detection needs zero detail shard fetches.
   - Make `mp_check_updates` return updated bootstrap state directly (or have `loadBootstrap(true)` pass `{ forceRefresh: true }` to a single `mp_get_bootstrap` call) so clicking **Check Updates** never scans and hydrates twice.
3. **Eliminate UI Freeze & Layout Thrashing (`ui/src/render.js`, `ui/src/helpers.js`, `ui/src/main.js`):**
   - Fix `clampCardPillRows` with **batched DOM read/write passes** (read all `offsetTop` values first, then apply all `item.hidden = true` writes) OR replace JS pill clamping with pure CSS (`max-height` + `overflow: hidden` or fixed pill budget), eliminating forced synchronous reflows.
   - Add **incremental rendering / pagination / "Show more" chunking** (e.g., render first 40–60 cards immediately and append more on scroll / button click, or `content-visibility: auto; contain-intrinsic-size` on `.mp-card`) so initial paint doesn't create 743 cards and 743 avatar requests at once.
   - Pre-index `installedById`, `pendingById`, `favSet`, `hiddenSet` once per `render()` and debounce `#search-input` (~100 ms).
