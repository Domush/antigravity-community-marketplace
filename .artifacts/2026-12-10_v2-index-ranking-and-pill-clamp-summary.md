# Summary: Registry `index-v2.json` Support, Weighted Default Sort, `On npm` Filter & 2-Row/6-Pill Cards

- **Date:** 2026-12-10
- **Version:** `1.1.0` (`package.json`, `plugin.json`, `package-lock.json`, `ui/src/helpers.js`)
- **Verification:** `npm run build:ui` built `ui/dist/marketplace.html` (`424.95 kB`), and `npm test` passed (`141/141` tests across `38` suites, logged to `Logs/marketplace-test.log`).

## Created Files
- `server/lib/hydrate.mjs` — `hydratePluginEntry`, `hydrateCatalogEntriesById`, and `resolveHydratedPluginEntry` helpers for merging full `release`, `repoUrl`, `license`, `minAppVersion`, and `securityReport.capabilities` from ETag-cached detail shards onto slim `index-v2.json` entries.
- `tests/v2-hydration-and-ui.test.mjs` — End-to-end tests for slim `index-v2` install hydration, `default` score sorting, `npmOnly` filtering, derived GitHub avatar fallback, and 6-pill / 2-row clamping.

## Modified Files
- `server/lib/catalog.mjs`, `server/index.mjs` — Switched catalog fetches and signature checks from `index.json` to `index-v2.json` (`index-v2.json.sig`).
- `server/lib/service.mjs`, `server/lib/self-update.mjs` — Hydrated installed plugins, `getPluginDetail`, `installPlugin`, and `stageSelfUpdate` from ETag-cached detail shards so slim `index-v2.json` entries support full verification and update tracking.
- `ui/marketplace.html`, `ui/src/main.js`, `ui/src/helpers.js`, `ui/src/render.js`, `ui/src/drawer.js`, `ui/src/drawer-sections.js`, `ui/src/styles.css`, `ui/dist/marketplace.html` — Set `default` (`Recommended`) as the default sort, added the `On npm` (`chk-npm-only`) filter chip, hydrated drawer details from `detail` first, and expanded card badges up to 6 pills clamped cleanly to 2 rows.
- `tests/catalog-key-rotation.test.mjs`, `tests/signing-and-catalog.test.mjs`, `tests/config-normalization-and-version.test.mjs` — Updated for `index-v2.json` and `1.1.0` release consistency.
- `package.json`, `plugin.json`, `package-lock.json`, `README.md`, `CHANGELOG.md` — Bumped version to `1.1.0` and updated user-facing documentation.
