# Implementation Plan: Card Security Flag Counts, Critical Threat Pills & npm/API Key Badges

**Date:** 2026-12-13

---

## Goal

Align the Community Plugin Marketplace sidebar UI (`ui/src/*`) and detail hydration (`server/lib/hydrate.mjs`) with the registry web portal so plugin cards display non-zero **High** (`critical + high`) and **Medium** security flag counts, critical-only threat pills, **npm** badges, and **API Key / OAuth** badges, while hiding `Sidebar UI` and low/medium capability pills from cards.

---

## Implementation Phases

### Phase 1: Metadata, Hydration & Card Rendering
1. **`ui/src/security-meta.js` & `ui/src/helpers.js`**:
   - Add `cli_installer_fs` label and description for scanner v1.3.0 parity.
   - Export `CRITICAL_CARD_CAPABILITIES` (`credential_access`, `prompt_injection_suspect`, `runs_shell_hooks`, `unpinned_remote_runtime`, `dynamic_code_exec`) and `selectCriticalCardCapabilities`.
2. **`server/lib/hydrate.mjs`**:
   - Preserve `findingCounts` from `detail?.securityReport?.findingCounts` or `pluginEntry.security?.findingCounts` in `hydratePluginEntry`.
3. **`ui/src/render.js` & `ui/src/styles.css`**:
   - Make the `Risk: <tier>` badge and non-zero `<N> High` / `<M> Med` flag count badges clickable buttons (`data-open-drawer="<id>" data-drawer-tab="audit"`).
   - Render `npm` (`.mp-badge-npm`) when `p.npm?.pkg` is present and `API Key / OAuth` (`.mp-risk-elevated`) when `p.requiresCredentials` is true.
   - Filter capability pills on cards to `CRITICAL_CARD_CAPABILITIES` only (styled `.mp-risk-high`), removing `Sidebar UI` and non-critical capability pills from cards while preserving install scope and pending-restart badges.
   - Keep `MAX_CARD_PILLS = 6` and 2-row clamping (`clampCardPillRows`).
   - Add `button.mp-badge`, `.mp-badge-flag-count`, and `.mp-badge-npm` styles in `ui/src/styles.css`.

### Phase 2: Build, Tests & Documentation
1. Rebuild the bundled single-file UI (`npm run build:ui` -> `ui/dist/marketplace.html`).
2. Update `tests/v2-hydration-and-ui.test.mjs` and `tests/ui-card-actions.test.mjs` to verify `findingCounts` hydration, High/Med flag count badges, critical-only threat pills, `npm` and `API Key / OAuth` badges, and hidden non-critical/zero-count pills.
3. Run `npm test` and write output to `Logs/test-results.log`.
4. Update `README.md`, `CHANGELOG.md`, `package.json`, and `plugin.json` (`1.1.3`), and write review & summary artifacts.
