# Automatic Runtime npm Dependency Installation Summary

**Date:** 2026-12-05

## Summary of Changes

Fixed in-app plugin installations, queued/locked updates, and marketplace self-updates so plugins declaring runtime npm `dependencies` in `package.json` automatically receive production `node_modules` (`--omit=dev --no-audit --no-fund --ignore-scripts`) before replacing the live plugin directory, while keeping `contentTreeSha256` verification deterministic and protecting existing installs on failure. Also restored `node_modules` in the local installed plugin copy at `C:\Users\domus\.gemini\config\plugins\domush--agy-community-marketplace`.

### Created Files
- `server/lib/npm-deps.mjs`: Shared helper providing `hasRuntimeDependencies`, `resolveNpmCliScript`, `resolveNpmInvocation`, `installRuntimeDependenciesSync`, `installRuntimeDependencies`, `getStageDepsPaths`, `cleanupStageDeps`, and `prepareStageWithDeps`.
- `tests/npm-deps.test.mjs`: Unit and integration tests covering dependency detection, Windows/Electron `npm` invocation resolution, failure propagation, `prepareStageWithDeps` retry reuse, `installPlugin` immediate and `EBUSY` fallback paths, marketplace `stageSelfUpdate` + `applyPendingUpdates` with `still_locked` retries, and `cleanupOrphanedArtifacts`.
- `.artifacts/2026-12-05_npm-install-on-plugin-updates.md`: Implementation plan artifact.
- `.artifacts/2026-12-05_npm-install-on-plugin-updates-review.md`: Code and architecture review artifact.

### Modified Files
- `server/lib/cli.mjs`: Replaced duplicate `resolveNpmCliScript` / `defaultInstallDependencies` helpers with `installRuntimeDependenciesSync` from `server/lib/npm-deps.mjs`.
- `server/lib/installer.mjs`: Integrated `prepareStageWithDeps` and `cleanupStageDeps` into `installPlugin` (with `installDepsFn` injection support), keeping `stageDir` pristine when falling back to `pending_restart`.
- `server/lib/pending-updates.mjs`: Integrated `prepareStageWithDeps` and `cleanupStageDeps` into `applySinglePendingUpdate` and `applyPendingUpdates` after `contentTreeSha256` and denylist checks, preserving prepared `.deps` across `still_locked` retries.
- `server/lib/pending-diagnostics.mjs`: Extended `cleanupOrphanedArtifacts` to protect active `.deps`/`.deps.tmp` folders and prune stale orphaned ones.
- `server/lib/service.mjs`: Updated `cancelPending` to clean up sibling `.deps`/`.deps.tmp` directories alongside `stageDir`.
- `CHANGELOG.md` & `README.md`: Documented `1.0.13` release notes and automatic runtime dependency setup.
- `package.json`, `package-lock.json`, `plugin.json`, `ui/src/bridge.js`, `ui/src/helpers.js`, `ui/dist/marketplace.html`, `tests/config-normalization-and-version.test.mjs`: Bumped release version to `1.0.13` (superseding `v1.0.12` after fixing cross-platform `path.win32`/`path.posix` resolution in `resolveNpmCliScript` for Linux CI) and rebuilt the UI bundle.

## Verification
- `npm run build:ui` (`Logs/build-ui-v1.0.13.log`): Built `ui/dist/marketplace.html` cleanly for `1.0.13`.
- `npm test` (`Logs/test-results-v1.0.13.log`): 139 tests across 37 suites passed (0 failed, 0 skipped).
- `audit-gate.js` (`Logs/audit-gate-npm-deps.log`): Passed with 0 violations across all 7 source/test files.
- Local plugin repair (`Logs/repair-local-install.log`): Installed 110 production packages into `C:\Users\domus\.gemini\config\plugins\domush--agy-community-marketplace` and verified `sidecars/marketplace/server.mjs` and `server/lib/service.mjs` import cleanly.
