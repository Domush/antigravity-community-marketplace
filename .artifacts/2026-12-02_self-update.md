# Self-Update Support via Queued Update System

**Date:** 2026-12-02

## Goal

Enable the Community Plugin Marketplace to update itself in-app using the queued (`pending_restart`) update system while keeping the marketplace hidden from the browsable and installed plugin grids.

## Decisions

1. **UI Surface:** Keep `filterSelfFromCatalogIndex` and `scanner-local` self-exclusion intact so the marketplace never appears as a regular plugin card. Upgrade the top **Marketplace Update Available** banner to queue the self-update directly via a dedicated `mp_self_update` app-only tool, falling back to **Get Update ↗** when the install is not self-updatable (e.g., outside a plugin root or missing from the registry index).
2. **Git / Symlink Installs:** Allow in-app self-update for `.git` checkouts and symlinked installs, and display an explicit warning in the banner before the user triggers the update so they know the checkout or symlink will be replaced by the downloaded release package.
3. **Safe Staging:** Always force `pending_restart` (`forcePendingRestart: true`) for self-updates so running server/UI files are never overwritten in-place, and ensure `spawnShutdownSwapWorker` uses a safe `cwd` outside the plugin folder on fallback `spawn`.

## Implementation Steps

### Phase 1: Backend Self-Update & Worker Fixes
1. **`server/lib/installer.mjs`:**
   - Add `forcePendingRestart = false` option to `installPlugin`. When `true`, skip `moveDirFn(stageDir, finalDir)` and immediately stage the verified extracted tarball via `stagePendingUpdate(...)` so self-updates always swap on restart.
2. **`server/lib/pending-updates.mjs`:**
   - In `spawnShutdownSwapWorker`, set `cwd` on the fallback `spawnFn` to `resolvedDataDir` (if it exists) or `os.tmpdir()` so the detached worker never holds a CWD handle on the marketplace's own directory on Windows.
3. **`server/lib/self-filter.mjs` & `server/lib/service.mjs`:**
   - Add a helper to inspect the running marketplace's own root directory (`selfRootDir`, defaulting to `path.resolve(__dirname, "../..")`), determine its `scope` (`"global"` or `"project"`), `slug`, `isGitRepo` (`.git` present), and `isSymlink` (`lstat().isSymbolicLink()`).
   - Expose `selfUpdateStatus` in `getBootstrap` (`structuredContent.selfUpdate`), combining `rawIndex` self-entry availability, local install scope/slug, and `.git`/symlink flags.
   - Add `service.selfUpdate({ workspaceRoot })`:
     - Looks up the marketplace entry in `rawIndex.plugins` via `isSelfMarketplacePlugin`.
     - Revalidates `denylist` (`catalog.getDenylist({ force: true })`).
     - Resolves the marketplace's current install `(scope, slug)` and calls `installPluginArtifact` with `replaceSlug: slug`, `forcePendingRestart: true`, and `pendingStageRoot`.
     - Upserts the pending update record and spawns the pending watcher (`spawnPendingWatcher`).
   - Add `TOOL_SCHEMAS.mp_self_update` in `server/lib/service.mjs` and register `mp_self_update` (app-only `visibility: ["app"]`) in `server/tools-mutating.mjs`.

### Phase 2: UI Banner Self-Update Flow
1. **`ui/src/helpers.js`:**
   - Track `state.selfUpdate` from `mp_get_bootstrap`.
   - Update `getSelfUpdateInfo()` to merge `state.catalog?.marketplaceClient`, `state.selfUpdate`, and `state.pendingUpdates` (suppressing the "Update Available" banner when a self-update is already staged in `state.pendingUpdates`, since the restart banner is shown).
2. **`ui/src/actions.js`, `ui/src/render.js`, `ui/src/main.js`:**
   - Add `executeSelfUpdate()` in `actions.js` calling `mp_self_update` and updating `state.pendingUpdates` / `state.requiresReload` / `loadBootstrap(false)`.
   - In `render.js`, when `selfUpdate.canSelfUpdate` is true, render **Update Now** (`data-self-update`) instead of **Get Update ↗**, and render an inline warning when `selfUpdate.isGitRepo` or `selfUpdate.isSymlink` is true.
   - Wire `data-self-update` click handling in `main.js`.
   - Rebuild the UI bundle (`npm run build:ui`).

### Phase 3: Verification & Documentation
1. Add unit/integration tests covering:
   - `forcePendingRestart: true` in `installer.mjs`
   - `service.selfUpdate()` staging from `rawIndex` (including legacy slug migration and `.git`/symlink detection)
   - `getSelfUpdateInfo()` and banner rendering with `canSelfUpdate`, `isGitRepo`/`isSymlink` warnings, and staged suppression
2. Run `npm test` and `npm run build:ui`.
3. Update `CHANGELOG.md` and `README.md` (if applicable) per `AGENTS.md` documentation rules, and write the final implementation summary artifact.
