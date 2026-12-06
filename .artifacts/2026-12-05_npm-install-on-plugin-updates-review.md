# Code & Architecture Review: Automatic Runtime npm Dependency Installation

**Date:** 2026-12-05
**Scope:** `server/lib/npm-deps.mjs`, `server/lib/cli.mjs`, `server/lib/installer.mjs`, `server/lib/pending-updates.mjs`, `server/lib/pending-diagnostics.mjs`, `server/lib/service.mjs`, `tests/npm-deps.test.mjs`, `CHANGELOG.md`, `README.md`

## Findings

1. **Pristine Integrity Verification Across Retries (`server/lib/pending-updates.mjs:78-168`, `server/lib/npm-deps.mjs:251-297`):**
   - `applySinglePendingUpdate` runs `computeContentTreeSha256(entry.stageDir)` and `isEntryDenied(entry, denylist)` before `prepareStageWithDeps`.
   - `prepareStageWithDeps` copies `stageDir` into `<stageDir>.deps.tmp`, executes `npm install --omit=dev --no-audit --no-fund --ignore-scripts`, and atomically renames to `<stageDir>.deps` only after exit code `0`.
   - Result: `entry.stageDir` is never mutated, so repeated `still_locked` retry ticks continue to match `entry.contentTreeSha256` and reuse `<stageDir>.deps` without re-running `npm install`.

2. **Immediate Install & `EBUSY` Fallback (`server/lib/installer.mjs:290-353`):**
   - When `forcePendingRestart` is `false`, `installPlugin` invokes `prepareStageWithDeps` after legacy folder rename checks.
   - If `moveDirFn(sourceDir, finalDir)` throws `isBusyLockError`, `cleanupStageDeps(stageDir)` removes `<stageDir>.deps` and `stagePendingUpdate` stages the untouched `stageDir` for background completion.

3. **Shared Cross-Platform `npm` Resolution (`server/lib/npm-deps.mjs:62-117`, `server/lib/cli.mjs:184-224`):**
   - Eliminated duplicate `resolveNpmCliScript` / `defaultInstallDependencies` logic from `server/lib/cli.mjs` in favor of `server/lib/npm-deps.mjs`.
   - `resolveNpmInvocation` uses `resolveWindowsNodeExecutable` so background/sidecar invocations running under Electron (`Antigravity.exe`) locate standalone `node.exe` and `npm-cli.js` cleanly.

4. **Orphaned Artifact & Cancellation Cleanup (`server/lib/pending-diagnostics.mjs:105-115`, `server/lib/service.mjs:376-380`):**
   - `cleanupOrphanedArtifacts` preserves `.deps` / `.deps.tmp` belonging to active `pendingUpdates` entries and prunes stale orphaned ones.
   - `service.cancelPending` cleans up both `stageDir` and its sibling `.deps` / `.deps.tmp` directories.

5. **Static Audit Gate & Line Ceiling:**
   - All modified/created files are under 500 lines (`service.mjs`: 480, `pending-updates.mjs`: 419, `installer.mjs`: 411, `cli.mjs`: 411, `npm-deps.mjs`: 297, `pending-diagnostics.mjs`: 148, `npm-deps.test.mjs`: 461).
   - `audit-gate.js` passed with 0 violations (`Logs/audit-gate-npm-deps.log`).

## Recommended Next Steps

1. Commit and release a new patch version (e.g., `v1.0.12`) so installed users receive automatic dependency installation on future updates.
2. Reload/restart the Antigravity App to verify the repaired `Community Plugins` sidecar opens cleanly in the sidebar.
