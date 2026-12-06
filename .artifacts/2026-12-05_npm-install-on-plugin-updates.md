# Automatic Runtime npm Dependency Installation on Plugin Installs & Updates

**Date:** 2026-12-05

## Goal

Ensure that every plugin installed or updated through the Community Plugin Marketplace—including marketplace self-updates via the in-app **Update Now** button—automatically installs runtime npm dependencies declared in `package.json` without breaking `contentTreeSha256` integrity verification or leaving partial/broken installs on failure.

## Root Cause Summary

- `server/lib/cli.mjs` previously owned an internal `defaultInstallDependencies` helper that ran `npm install --omit=dev --no-audit --no-fund --ignore-scripts` during terminal installs.
- `installPlugin` (`server/lib/installer.mjs`) and `applySinglePendingUpdate` (`server/lib/pending-updates.mjs`) extracted verified GitHub release tarballs (which omit `node_modules`) and swapped them directly into `plugins/<slug>`, wiping out `node_modules` on updates and causing plugins with runtime dependencies (including `domush--agy-community-marketplace` itself on `v1.0.11`) to fail with `ERR_MODULE_NOT_FOUND`.

## Implementation Steps

### Phase 1: Shared Runtime Dependency Helper (`server/lib/npm-deps.mjs`)
1. Extract and unify npm resolution and execution logic into `server/lib/npm-deps.mjs`:
   - `hasRuntimeDependencies(pluginDir)`: returns `true` only when `package.json` exists and declares a non-empty `dependencies` object; throws on invalid `pluginDir` or malformed `package.json`.
   - `resolveNpmInvocation({ execPath, env, platform })`: resolves a standalone `node` binary on Windows via `resolveWindowsNodeExecutable` when running inside Electron (`Antigravity.exe`), locates `npm-cli.js` (checking `npm_execpath` and `<nodeDir>/node_modules/npm/bin/npm-cli.js` or `../lib/node_modules/npm/bin/npm-cli.js`), and falls back cleanly to `npm.cmd`/`npm`.
   - `installRuntimeDependenciesSync(targetDir, options)` for the synchronous CLI (`server/lib/cli.mjs`).
   - `installRuntimeDependencies(targetDir, options)` (async `spawn` with timeout and `windowsHide: true`) for `installer.mjs` and `pending-updates.mjs`.
   - `prepareStageWithDeps(stageDir, { fsOps, installDepsFn })`: keeps `stageDir` pristine by copying to `<stageDir>.deps.tmp`, running `installDepsFn`, and atomically renaming to `<stageDir>.deps` (reusing `<stageDir>.deps` on `still_locked` retries).
2. Update `server/lib/cli.mjs` to delegate to `installRuntimeDependenciesSync` instead of duplicating `resolveNpmCliScript`/`defaultInstallDependencies`.

### Phase 2: Wire Immediate & Queued/Self-Update Pipelines
1. **`server/lib/installer.mjs` (`installPlugin`):**
   - Keep `forcePendingRestart: true` staging pristine `stageDir` directly.
   - For immediate installs/updates of plugins with runtime `dependencies`, run `prepareStageWithDeps(stageDir)` after `legacyDir` migration checks and swap `sourceDir` into `finalDir`.
   - If `moveDirFn` fails with `isBusyLockError`, clean up `<stageDir>.deps` and stage the pristine `stageDir` via `stagePendingUpdate`.
   - Clean up `stageDir` (when `preparedDir` was swapped) and any leftover `.deps`/`.deps.tmp` directories in error handlers.
2. **`server/lib/pending-updates.mjs` (`applySinglePendingUpdate`):**
   - Verify `computeContentTreeSha256(entry.stageDir)` and `isEntryDenied(entry, denylist)` **before** preparing dependencies, so `entry.stageDir` always matches the audited `contentTreeSha256` across `still_locked` retries.
   - On `integrity_mismatch` or denylist rejection, also clean up any `<stageDir>.deps`/`.deps.tmp` sibling directories.
   - When `hasRuntimeDependencies(entry.stageDir)` is `true`, prepare `<stageDir>.deps` via `prepareStageWithDeps` and pass `sourceDir` to `moveDirFn`. If `moveDirFn` returns `still_locked`, preserve `<stageDir>.deps` so retries do not re-run `npm install`; once `moveDirFn` succeeds, remove `entry.stageDir`.
3. **`server/lib/pending-diagnostics.mjs` & `server/lib/service.mjs`:**
   - Extend `cleanupOrphanedArtifacts` to prune orphaned `.install.<hex>.tmp.deps` and `.deps.tmp` directories whose base stage directory is not active.
   - Update `cancelPending` in `server/lib/service.mjs` to remove `<stageDir>.deps` and `<stageDir>.deps.tmp` when cancelling staged updates.

### Phase 3: Tests, Documentation & Local Repair
1. Add unit and integration tests covering `npm-deps.mjs`, `installPlugin` dependency installation (and `EBUSY` fallback to `pending_restart`), and `applyPendingUpdates` (`still_locked` retry reuse, `integrity_mismatch` cleanup, and self-update swap with `dependencies`).
2. Update `CHANGELOG.md` (and `README.md` if needed) per `AGENTS.md` documentation rules.
3. Run `npm run build:ui`, `npm test` (writing output to `Logs/`), and verify clean startup of the user's installed `C:\Users\domus\.gemini\config\plugins\domush--agy-community-marketplace` after restoring its `node_modules`.
4. Write review and summary artifacts under `.artifacts/`.

## Edge Cases
- **Zero-dependency plugins & missing `package.json`:** `hasRuntimeDependencies` returns `false`; no directory copy or `npm` spawn occurs.
- **Content-tree integrity across retries:** `stageDir` is never mutated by `npm install`, so `computeContentTreeSha256(entry.stageDir)` remains deterministic even across multiple `still_locked` attempts.
- **Failed `npm install`:** Partial `.deps.tmp` directory is removed and the live `finalDir` installation remains untouched.
- **Host executable is Electron (`Antigravity.exe`):** `resolveNpmInvocation` resolves standalone `node.exe` and its bundled `npm-cli.js` (or sets `ELECTRON_RUN_AS_NODE=1` if falling back).
