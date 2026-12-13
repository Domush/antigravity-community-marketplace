# Marketplace End-to-End Performance Optimization Plan

**Date:** 2026-12-13  
**Review Reference:** `.artifacts/2026-12-13_marketplace-slowness-review.md`  
**Target Version:** `1.1.1`

---

## Goal

Reduce cold/warm marketplace bootstrap and refresh latency from **~15–60 seconds** down to **< 100 ms** for cached first-paint population and **< 500 ms** for warm/background revalidation, while eliminating main-thread UI freezes and keeping all files under the 500-line ceiling with zero regressions across the test suite.

---

## Implementation Phases

### Phase 1: Local Plugin Scanner & Tree Hashing (`server/lib/tarball.mjs`, `server/lib/scanner-local.mjs`)
1. **Skip unnecessary Tier 1 hashing when `byTreeHash` is empty or runtime artifact dirs exist:**
   - In `scanScopeDirectory` (`server/lib/scanner-local.mjs`), check `catalogLookup.byTreeHash.size > 0` before calling `computeContentTreeSha256`. With slim `index-v2.json` (`release.contentTreeSha256` omitted), `byTreeHash.size === 0`, immediately skipping all unmanaged directory tree hashing.
   - When `byTreeHash.size > 0`, inspect top-level directory entries first: if non-tarball runtime/virtualenv dirs exist (`.venv`, `venv`, `node_modules`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.tox`) or file count exceeds `2,500`, skip Tier 1 `exact_hash` (cannot match a clean GitHub tarball) and proceed directly to Tier 2 (`detectOriginRepoId`).
2. **Parallelize local scanning & hashing:**
   - Keep `computeContentTreeSha256` strict (no exclusions) for tarball extraction and pending-update verification; add optional `maxFiles` early abort and bounded concurrent file reads (batch size 16, hashing in sorted order).
   - Parallelize `inspectLocalSurfaces` (`mcp_config.json`, `hooks.json`, `skills/`, `agents/`), `scanScopeDirectory` plugin entries, and `scanInstalledPlugins` across `globalActive`, `globalDisabled`, `projectActive`, `projectDisabled` using `Promise.all`.

### Phase 2: Stale-While-Revalidate Catalog Caching & Single-Pass Refresh (`server/lib/catalog.mjs`, `server/lib/hydrate.mjs`, `server/lib/service-config.mjs`, `server/lib/service.mjs`, `ui/src/actions.js`)
1. **Parallel cold-cache `.sig` fetches & batched `etags.json` metadata writes (`server/lib/catalog.mjs`):**
   - When `entry.etag && cachedVerified` is missing (cold fetch), fetch `${fileName}` and `${fileName}.sig` concurrently via `Promise.all` (preserving single-request `304 Not Modified` behavior when `entry.etag` exists).
   - Support `{ staleWhileRevalidate = false, onRevalidate = null }` in `fetchSignedJson` / `getIndex` / `getDenylist` / `getPluginDetail`: when verified cached data exists on disk past `SOFT_TTL_MS`, return verified cached data immediately with `{ fromCache: true, staleRevalidating: true }` and deduplicate a background refresh promise.
   - Deduplicate concurrent in-flight fetches (`this.inflight`) and batch/coalesce `etags.json` writes.
2. **Fast hydration & single-pass bootstrap/update (`server/lib/hydrate.mjs`, `server/lib/service.mjs`, `server/lib/service-config.mjs`, `ui/src/actions.js`):**
   - Add `staleWhileRevalidate` support in `hydrateCatalogEntriesById` / `hydrateCatalogForInstalled` so `getBootstrap` never blocks on `N` detail shard HTTP fetches when verified/cached shards exist.
   - Add optional `forceRefresh` to `mp_get_bootstrap` schema (`TOOL_SCHEMAS.mp_get_bootstrap`) and optional `ifRevalidating` to `mp_check_updates` (`TOOL_SCHEMAS.mp_check_updates`) so:
     - Initial `loadBootstrap(false)` returns cached/verified data immediately and—only if `revalidating: true`—awaits background revalidation via `mp_check_updates({ ifRevalidating: true })`, re-hydrating UI state only when `changed === true`.
     - Clicking **Check Updates** (`loadBootstrap(true)`) executes a single `mp_get_bootstrap({ forceRefresh: true })` round-trip instead of calling `mp_check_updates` followed by `mp_get_bootstrap`.

### Phase 3: UI Layout Thrashing Fix & Chunked Rendering (`ui/src/render.js`, `ui/src/helpers.js`, `ui/src/main.js`, `ui/src/actions.js`, `ui/src/styles.css`, `ui/marketplace.html`)
1. **Eliminate forced synchronous reflows in `clampCardPillRows` (`ui/src/render.js`):**
   - Split `clampCardPillRows(rootEl)` into strictly separated DOM phases:
     1) unhide only previously clamped items (`dataset.rowClamped === "1"`),
     2) read all `offsetTop` values into memory across all target `.mp-pill-row` elements,
     3) apply all `item.hidden = true` writes at the end—zero interleaved read/write layout thrashing, preserving the existing unit-test contract.
2. **Chunked / Incremental Grid Rendering (`ui/src/render.js`, `ui/src/helpers.js`, `ui/src/main.js`, `ui/marketplace.html`, `ui/src/styles.css`):**
   - Render `PAGE_SIZE = 48` cards initially (resetting when search/filter/tab/sort changes) with a lightweight **"Show More"** footer bar + `IntersectionObserver` auto-append so only ~48 cards and avatars mount initially instead of 743.
   - When appending the next chunk, append only the new card HTML (`insertAdjacentHTML`) and run `clampCardPillRows` only on the newly added `.mp-pill-row` nodes.
   - Pre-index `favSet`, `hiddenSet`, `installsById`, and `pendingById` once per `render()` pass and pass to `renderCard(p, ctx)` (keeping `renderCard(p)` backward-compatible for unit tests).
   - Add `content-visibility: auto; contain-intrinsic-size: auto 210px;` on `.mp-card` and debounce `#search-input` by 100 ms.

---

## Edge Cases & File Size Guardrails

- **Tamper detection (`tests/signing-and-catalog.test.mjs`):** Always verify disk cache via `readVerifiedCache` before returning stale data; if cached signature/bytes fail verification, `cachedVerified` is `null` and `fetchSignedJson` blocks to re-fetch cleanly.
- **304 `.sig` contract (`tests/signing-and-catalog.test.mjs`):** Only parallelize `.sig` fetch when `!entry.etag || !cachedVerified`; when `If-None-Match` is sent, fetch `.sig` only if server responds `200`.
- **500-line ceiling:** Keep every modified file well under 500 lines (extracting helpers cleanly if `service.mjs` approaches ~490 lines).
- **UI bundle rebuild:** Run `npm run build:ui` after UI edits so `ui/dist/marketplace.html` stays in sync.

---

## Verification Strategy

1. Add new unit/integration tests covering:
   - Skipping Tier 1 hashing when `byTreeHash` is empty or `.venv`/`node_modules` are present, while preserving `exact_hash` for clean git clones and `repo_origin` for `.git`/manifest plugins.
   - `staleWhileRevalidate` returning verified cached index/detail immediately and updating cache in background without blocking.
   - Single-pass `mp_get_bootstrap({ forceRefresh: true })` and batched `clampCardPillRows` + chunked rendering state.
2. Rebuild UI (`npm run build:ui`), run full test suite (`npm test`), run static audit gate if applicable, and re-run the timing benchmarks to verify before/after latency.
