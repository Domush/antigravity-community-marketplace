# Self-Update Support Implementation Summary

**Date:** 2026-12-02

## Summary of Changes

Implemented in-app self-update support for the Community Plugin Marketplace using the queued (`pending_restart`) update system while keeping the marketplace hidden from the browsable and installed plugin grids.

### Created Files
- `server/lib/self-update.mjs`: Added `inspectSelfInstall` (detects global/project scope, slug, `.git` checkout, and symlink status for the running marketplace directory against the raw registry index) and `stageSelfUpdate` (validates and stages self-updates with `forcePendingRestart: true`).
- `tests/self-update.test.mjs`: Added unit and integration tests for `forcePendingRestart`, `inspectSelfInstall`, `service.selfUpdate` / `mp_self_update`, self-toggle/uninstall guards, UI `getSelfUpdateInfo` staged suppression, and `spawnShutdownSwapWorker` fallback `cwd`.
- `.artifacts/2026-12-02_self-update.md`: Implementation plan artifact.

### Modified Files
- `server/lib/installer.mjs`: Added `forcePendingRestart = false` to `installPlugin` so self-updates skip in-place directory replacement and always stage via `stagePendingUpdate`.
- `server/lib/pending-updates.mjs`: Set `cwd` on the `spawnShutdownSwapWorker` fallback `spawnFn` to `resolvedDataDir` (or `os.tmpdir()`) so the detached swap worker never holds a CWD handle on the marketplace's own folder.
- `server/lib/service-config.mjs`: Added `TOOL_SCHEMAS.mp_self_update` and moved `summarizeStatus` here (re-exported by `service.mjs`) to keep `service.mjs` under the 500-line ceiling.
- `server/lib/service.mjs`: Added `selfRootDir` option, `selfUpdate` metadata in `getBootstrap`, `selfUpdate` method + `mp_self_update` dispatch in `executeTool`, and fail-fast guards preventing self-disable/self-uninstall.
- `server/tools-mutating.mjs`: Registered app-only (`visibility: ["app"]`) tool `mp_self_update`.
- `ui/src/helpers.js`: Added `state.selfUpdate` and `state.selfUpdateBusy`, and updated `getSelfUpdateInfo()` to merge `selfUpdate` status and hide the update banner once a self-update is already staged.
- `ui/src/actions.js`: Saved `data.selfUpdate` in `loadBootstrap` and added `executeSelfUpdate()`.
- `ui/src/render.js`: Updated the `Marketplace Update Available` banner to render **Update Now** (`data-self-update`) when `canSelfUpdate` is true (falling back to **Get Update ↗** otherwise), with an explicit warning when the install is a `.git` repo or symlink.
- `ui/src/main.js`: Wired `data-self-update` click handling to `executeSelfUpdate()`.
- `ui/src/styles.css` & `ui/dist/marketplace.html`: Styled `.mp-alert-warning-note` and rebuilt the single-file UI bundle (`npm run build:ui`).
- `CHANGELOG.md` & `README.md`: Documented the in-app self-update capability.

## Verification
- `npm run build:ui`: Built `ui/dist/marketplace.html` with 0 warnings.
- `npm test`: All 129 tests across 35 suites passed.
