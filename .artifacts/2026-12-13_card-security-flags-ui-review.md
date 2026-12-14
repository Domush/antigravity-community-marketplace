# Implementation Review: Card Security Flag Counts, Critical Threat Pills & npm/API Key Badges

**Date:** 2026-12-13  
**Reviewed Scope:** `ui/src/render.js`, `ui/src/security-meta.js`, `ui/src/helpers.js`, `ui/src/styles.css`, `server/lib/hydrate.mjs`, built `ui/dist/marketplace.html`, tests, and release docs.

---

## Findings & Verification

1. **Card Flag Counts & Critical-Only Threat Pills (`ui/src/render.js`, `ui/src/security-meta.js`)**
   - `renderFlagCountBadges` (`ui/src/render.js:44-76`) emits non-zero `<N> High` (folding `critical + high` with exact breakdown tooltip) and `<M> Med` clickable badges (`data-open-drawer="<id>" data-drawer-tab="audit"`) while omitting zero counts.
   - `selectCriticalCardCapabilities` (`ui/src/security-meta.js:62-71`) restricts card threat pills to `CRITICAL_CARD_CAPABILITIES` (`credential_access`, `prompt_injection_suspect`, `runs_shell_hooks`, `unpinned_remote_runtime`, `dynamic_code_exec`), hiding `Sidebar UI` and low/medium capabilities from cards while preserving install-scope and pending-restart status badges.
   - `renderPackageAndCredBadges` (`ui/src/render.js:78-92`) renders `npm` (`.mp-badge-npm`) and `API Key / OAuth` (`.mp-risk-elevated`), capped at `MAX_CARD_PILLS = 6` with 2-row clamping (`clampCardPillRows`).

2. **Detail Hydration & Version Consistency (`server/lib/hydrate.mjs`, `package.json`, `plugin.json`)**
   - `hydratePluginEntry` (`server/lib/hydrate.mjs:15-43`) preserves `findingCounts` from `detail?.securityReport?.findingCounts` or `pluginEntry.security?.findingCounts`.
   - All modified files remain below the 500-line ceiling (`ui/src/render.js`: 463, `ui/src/security-meta.js`: 151, `ui/src/helpers.js`: 469, `server/lib/hydrate.mjs`: 113).
   - `npm run build:ui` built `ui/dist/marketplace.html` cleanly and `npm test` passed **145/145** tests across **41** suites (`Logs/test-results.log`).

## Recommended Next Steps
- Review `git status` / `git diff` in `C:\GitHub\antigravity-community-marketplace` and commit/push when ready to release `v1.1.3`.
