import { buildCardActionModel, renderSplitActionButton } from "./card-actions.js";
import {
  capDescription,
  capLabel,
  classifyInstallStatus,
  esc,
  eyeIconSvg,
  getActiveFilterCount,
  getFilteredPlugins,
  getInstallsFor,
  getPendingUpdatesFor,
  isEverythingAntigravityPlugin,
  PAGE_SIZE,
  renderPluginIcon,
  riskDescription,
  scopeBadge,
  selectCriticalCardCapabilities,
  starIconSvg,
  state,
} from "./helpers.js";
import {
  populateCategoryDropdown,
  populateProjectSelector,
  renderAlerts,
} from "./render-header.js";

export {
  buildCardActionModel,
  populateCategoryDropdown,
  populateProjectSelector,
  renderAlerts,
};

const MAX_CARD_PILLS = 6;

function toNonNegInt(val) {
  return Number.isInteger(val) && val > 0 ? val : 0;
}

function renderAuditDrawerBadge(pluginId, cssClass, title, text) {
  return `<button type="button" class="${esc(cssClass)}" data-open-drawer="${esc(pluginId)}" data-drawer-tab="audit" title="${esc(title)}">${esc(text)}</button>`;
}

function renderFlagCountBadges(findingCounts, pluginId) {
  const critCount = toNonNegInt(findingCounts?.critical);
  const highOnlyCount = toNonNegInt(findingCounts?.high);
  const highTotal = critCount + highOnlyCount;
  const medCount = toNonNegInt(findingCounts?.medium);
  const badges = [];

  if (highTotal > 0) {
    const highTitle =
      critCount > 0 && highOnlyCount > 0
        ? `${critCount} critical and ${highOnlyCount} high-severity security flags. Click to inspect audit.`
        : critCount > 0
          ? `${critCount} critical-severity security ${critCount === 1 ? "flag" : "flags"}. Click to inspect audit.`
          : `${highOnlyCount} high-severity security ${highOnlyCount === 1 ? "flag" : "flags"}. Click to inspect audit.`;
    badges.push(renderAuditDrawerBadge(pluginId, "mp-badge mp-risk-high mp-badge-flag-count", highTitle, `${highTotal} High`));
  }

  if (medCount > 0) {
    badges.push(
      renderAuditDrawerBadge(
        pluginId,
        "mp-badge mp-risk-elevated mp-badge-flag-count",
        `${medCount} medium-severity security ${medCount === 1 ? "flag" : "flags"}. Click to inspect audit.`,
        `${medCount} Med`
      )
    );
  }

  return badges;
}

function renderPackageAndCredBadges(p) {
  const badges = [];
  const npmPkg = typeof p?.npm?.pkg === "string" ? p.npm.pkg.trim() : "";
  if (npmPkg) {
    const downloads = Number.isFinite(p?.npm?.weeklyDownloads) ? p.npm.weeklyDownloads : 0;
    badges.push(
      `<span class="mp-badge mp-badge-npm" title="${esc(`Published on npm: ${npmPkg} (${downloads} weekly downloads)`)}">npm</span>`
    );
  }
  if (p?.requiresCredentials) {
    badges.push(
      `<span class="mp-badge mp-risk-elevated" title="Requires external API keys or OAuth login credentials">API Key / OAuth</span>`
    );
  }
  return badges;
}

/**
 * Clamp each card's `.mp-pill-row` to at most 2 wrapped rows so extra pills
 * never spill onto a 3rd row or get half-clipped.
 * Uses strictly separated DOM read and write passes to avoid layout thrashing.
 */
export function clampCardPillRows(rootEl, rows = null) {
  const targetRows = Array.isArray(rows)
    ? rows
    : rootEl?.querySelectorAll
      ? [...rootEl.querySelectorAll(".mp-card .mp-pill-row")]
      : [];
  if (targetRows.length === 0) return;

  const rowItems = targetRows.map((row) => [...row.children]);

  // Pass 1 (Write): unhide only previously clamped pills before measuring
  for (const items of rowItems) {
    for (const item of items) {
      if (item.dataset?.rowClamped === "1") {
        item.hidden = false;
        delete item.dataset.rowClamped;
      }
    }
  }

  // Pass 2 (Read): measure offsetTop across all rows without mutating DOM
  const toHide = [];
  for (const items of rowItems) {
    const rowTops = [];
    for (const item of items) {
      if (item.hidden) continue;
      const top = item.offsetTop;
      if (rowTops.length === 0 || top > rowTops[rowTops.length - 1] + 2) {
        rowTops.push(top);
      }
      if (rowTops.length > 2) {
        toHide.push(item);
      }
    }
  }

  // Pass 3 (Write): hide overflow pills in a single batch
  for (const item of toHide) {
    item.hidden = true;
    item.dataset.rowClamped = "1";
  }
}

export function buildRenderContext() {
  const installsById = new Map();
  for (const inst of state.installed || []) {
    const key = String(inst.id || "").toLowerCase();
    if (!key) continue;
    const list = installsById.get(key);
    if (list) list.push(inst);
    else installsById.set(key, [inst]);
  }
  const pendingById = new Map();
  for (const pu of state.pendingUpdates || []) {
    const key = String(pu.id || "").toLowerCase();
    if (!key) continue;
    const list = pendingById.get(key);
    if (list) list.push(pu);
    else pendingById.set(key, [pu]);
  }
  return {
    favSet: new Set(state.prefs.favorites || []),
    hiddenSet: new Set(state.prefs.hidden || []),
    installsById,
    pendingById,
    activeAuthor: typeof state.author === "string" ? state.author.trim().toLowerCase() : "",
  };
}

export function renderCard(p, ctx = null) {
  const favSet = ctx ? ctx.favSet : new Set(state.prefs.favorites || []);
  const hiddenSet = ctx ? ctx.hiddenSet : new Set(state.prefs.hidden || []);
  const isFav = favSet.has(p.id);
  const isHidden = hiddenSet.has(p.id);

  const idKey = String(p.id || "").toLowerCase();
  const installs = ctx ? ctx.installsById.get(idKey) || [] : getInstallsFor(p.id);
  const pendingUpdates = ctx ? ctx.pendingById.get(idKey) || [] : getPendingUpdatesFor(p.id);
  const isBusy = state.busyIds.has(p.id);
  const { globalInst, projectInst, mainAction, menuItems } = buildCardActionModel(
    p,
    installs,
    isBusy,
    pendingUpdates
  );

  const riskTier = p.security?.riskTier || "unverified";
  const riskBadgeEl = p.isManualOnly
    ? `<span class="mp-badge mp-risk-${esc(riskTier)}" title="${esc(riskDescription(riskTier))}">Risk: ${esc(riskTier)}</span>`
    : renderAuditDrawerBadge(
        p.id,
        `mp-badge mp-risk-${riskTier}`,
        riskDescription(riskTier),
        `Risk: ${riskTier}`
      );
  const flagBadges = renderFlagCountBadges(p.security?.findingCounts, p.id);
  const statusBadges = [
    scopeBadge(globalInst, "Global", p),
    scopeBadge(projectInst, "Project", p),
    ...pendingUpdates.map(
      (pu) =>
        `<span class="mp-badge mp-risk-elevated" title="Verified v${esc(pu.version)} is staged in ${esc(pu.scope)} scope and will finish installing when Antigravity restarts">Pending Restart: v${esc(pu.version)} (${esc(pu.scope)})</span>`
    ),
  ].filter(Boolean);
  const criticalCapBadges = selectCriticalCardCapabilities(
    p.security?.capabilities,
    Math.max(0, MAX_CARD_PILLS - 1 - flagBadges.length)
  ).map((c) => `<span class="mp-badge mp-risk-high" title="${esc(capDescription(c))}">${esc(capLabel(c))}</span>`);
  const extraMetaBadges = renderPackageAndCredBadges(p);
  const cardPills = [
    riskBadgeEl,
    ...flagBadges,
    ...criticalCapBadges,
    ...statusBadges,
    ...extraMetaBadges,
  ].slice(0, MAX_CARD_PILLS);
  const summaryText = p.summary || "No description provided.";
  const authorLogin = typeof p?.author?.login === "string" ? p.author.login.trim() : "";
  const activeAuthor = ctx
    ? ctx.activeAuthor
    : typeof state.author === "string"
      ? state.author.trim().toLowerCase()
      : "";
  const isAuthorFiltered = Boolean(
    activeAuthor && authorLogin && activeAuthor === authorLogin.toLowerCase()
  );
  const authorEl =
    !p.isManualOnly && authorLogin && authorLogin.toLowerCase() !== "unknown"
      ? `<button type="button" class="mp-author-btn${isAuthorFiltered ? " is-active" : ""}" data-filter-author="${esc(authorLogin)}" aria-pressed="${isAuthorFiltered}" title="${esc(isAuthorFiltered ? `Clear author filter (${authorLogin})` : `Show all plugins by ${authorLogin}`)}">${esc(authorLogin)}</button>`
      : esc(authorLogin || "unknown");

  const actionButtons = [];
  const splitButtonHtml = renderSplitActionButton(p, { mainAction, menuItems }, isBusy);
  if (splitButtonHtml) {
    actionButtons.push(splitButtonHtml);
  }

  // Tier 3 opt-in suggestion banner on unlinked manual plugin cards
  const primaryManual = p.isManualOnly ? installs[0] : null;
  const suggestionBanner =
    p.isManualOnly && primaryManual && (p.suggestedMatches || []).length > 0
      ? `
        <div class="mp-panel" style="padding:8px">
          <div style="font-size:11px;font-weight:600">Possible registry match (verify author before adopting):</div>
          ${p.suggestedMatches
            .map(
              (m) => `
                <div class="mp-finding-head" style="font-size:11px">
                  <span><code>${esc(m.id)}</code> &middot; v${esc(m.version)} &middot; &#9733; ${esc(m.stars)}</span>
                  <button type="button" class="mp-btn" data-action="review-adopt" data-id="${esc(m.id)}" data-scope="${esc(primaryManual.scope)}" data-replace-slug="${esc(primaryManual.slug)}" data-replace-enabled="${primaryManual.enabled !== false}" title="Inspect and adopt ${esc(m.id)} from the verified registry">
                    Review &amp; Adopt
                  </button>
                </div>
              `
            )
            .join("")}
        </div>
      `
      : "";

  const titleHtml = p.isManualOnly
    ? `<div class="mp-card-ident">
          ${renderPluginIcon(p)}
          <div class="mp-card-title">
            <span class="mp-card-name">${esc(p.name)}</span>
            <div class="mp-card-sub">
              ${authorEl} &middot; v${esc(p.version)} &middot; &#9733; ${esc(p.stats?.stars ?? 0)}
            </div>
          </div>
        </div>`
    : `<div class="mp-card-ident">
          ${renderPluginIcon(p)}
          <div class="mp-card-title">
            <button type="button" class="mp-card-title-btn" data-open-drawer="${esc(p.id)}" data-drawer-tab="overview" title="Open README, release notes, and repository details">
              <span class="mp-card-name">${esc(p.name)}</span>
            </button>
            <div class="mp-card-sub">
              ${authorEl} &middot; v${esc(p.version)} &middot; &#9733; ${esc(p.stats?.stars ?? 0)}
            </div>
          </div>
        </div>`;

  const isOfficialAuthor = isEverythingAntigravityPlugin(p);
  const isMenuOpen = state.openActionMenuId === p.id && menuItems.length > 0;
  const officialBarHtml = isOfficialAuthor
    ? `<div class="mp-card-official-bar"><span class="mp-badge mp-badge-official" title="Official plugin maintained by @EverythingAntigravity">Official @EverythingAntigravity plugin</span></div>`
    : "";
  const cardClasses = ["mp-card"];
  if (isHidden) cardClasses.push("is-hidden-item");
  if (isOfficialAuthor) cardClasses.push("mp-card-official");
  if (isMenuOpen) cardClasses.push("has-open-menu");

  return `
    <article class="${cardClasses.join(" ")}">
      ${officialBarHtml}
      <div class="mp-card-head">
        ${titleHtml}
        <div class="mp-card-quick">
          <button type="button" class="mp-icon-btn mp-eye-btn ${isHidden ? "is-active" : ""}" data-pref="hidden" data-id="${esc(p.id)}" aria-label="${isHidden ? "Unhide plugin in catalog" : "Hide plugin from default view"}" title="${isHidden ? "Unhide plugin in catalog" : "Hide plugin from default view"}">
            ${eyeIconSvg(isHidden)}
          </button>
          <button type="button" class="mp-icon-btn mp-fav-btn ${isFav ? "is-active" : ""}" data-pref="favorites" data-id="${esc(p.id)}" aria-label="${isFav ? "Remove from Favorites" : "Add to Favorites"}" title="${isFav ? "Remove from Favorites" : "Add to Favorites"}">
            ${starIconSvg(isFav)}
          </button>
        </div>
      </div>

      <p class="mp-summary">${esc(summaryText)}</p>

      <div class="mp-pill-row">
        ${cardPills.join("")}
      </div>
      ${suggestionBanner}

      <div class="mp-card-footer">
        <div class="mp-btn-group">${actionButtons.join("")}</div>
        ${
          !p.isManualOnly
            ? `<div class="mp-btn-group mp-drawer-actions">
                <button type="button" class="mp-btn mp-btn-details" data-open-drawer="${esc(p.id)}" data-drawer-tab="overview" title="View README, security audit, release notes, and repository links">Details</button>
              </div>`
            : ""
        }
      </div>
    </article>
  `;
}

export function updateFilterControls() {
  const activeCount = getActiveFilterCount();
  const hasAuthorFilter = Boolean(typeof state.author === "string" && state.author.trim());
  const hasNonDefaultSort = state.sort !== "default";
  const toggleBtn = document.getElementById("btn-toggle-filters");
  const clearBtn = document.getElementById("btn-clear-filters");
  const drawerEl = document.getElementById("filter-drawer");
  const authorRow = document.getElementById("active-author-row");
  const clearAuthorBtn = document.getElementById("btn-clear-author");

  if (toggleBtn) {
    toggleBtn.textContent = activeCount > 0 ? `Filters (${activeCount})` : "Filters";
    toggleBtn.setAttribute("aria-expanded", String(state.filtersOpen));
    toggleBtn.classList.toggle("is-active", state.filtersOpen || activeCount > 0);
    toggleBtn.title = activeCount > 0
      ? `Show or hide filters (${activeCount} active)`
      : "Show or hide category, surface, risk, and sort filters";
  }
  if (clearBtn) {
    clearBtn.hidden = activeCount === 0 && !hasNonDefaultSort && !hasAuthorFilter;
  }
  if (drawerEl) {
    drawerEl.hidden = !state.filtersOpen;
  }
  if (authorRow && clearAuthorBtn) {
    authorRow.hidden = !hasAuthorFilter;
    if (hasAuthorFilter) {
      clearAuthorBtn.innerHTML = `Author: ${esc(state.author.trim())} &times;`;
    }
  }
}

let lastFilterSignature = "";
let lastFilteredPlugins = [];

function getFilterSignature() {
  return [
    state.tab,
    state.query,
    state.author,
    state.category,
    state.surface,
    state.maxRisk,
    state.sort,
    state.noCredsOnly ? 1 : 0,
    state.npmOnly ? 1 : 0,
    state.showHidden ? 1 : 0,
  ].join("|");
}

function countPluginsWithUpdates(plugins, installsById) {
  if (installsById.size === 0) return 0;
  let count = 0;
  for (const p of plugins) {
    const key = String(p?.id || "").toLowerCase();
    const installs = installsById.get(key);
    if (installs && installs.some((inst) => classifyInstallStatus(inst, p).hasUpdate)) {
      count += 1;
    }
  }
  return count;
}

function updateLoadMoreBar(renderedCount, totalCount) {
  const bar = document.getElementById("load-more-bar");
  if (!bar) return;
  if (renderedCount >= totalCount) {
    bar.hidden = true;
    bar.innerHTML = "";
    return;
  }
  const remaining = totalCount - renderedCount;
  const nextStep = Math.min(PAGE_SIZE, remaining);
  bar.hidden = false;
  bar.innerHTML = `
    <span class="mp-muted">Showing ${renderedCount} of ${totalCount} plugins</span>
    <div class="mp-btn-group">
      <button type="button" id="btn-show-more" class="mp-btn">Show ${nextStep} more</button>
      <button type="button" id="btn-show-all" class="mp-btn">Show all (${remaining} remaining)</button>
    </div>
  `;
}

export function appendMoreCards(count = PAGE_SIZE) {
  const grid = document.getElementById("plugin-grid");
  if (!grid || lastFilteredPlugins.length === 0) return;

  const prevCount = Math.min(state.visibleCount || PAGE_SIZE, lastFilteredPlugins.length);
  if (prevCount >= lastFilteredPlugins.length) return;

  const nextCount = count === Infinity
    ? lastFilteredPlugins.length
    : Math.min(lastFilteredPlugins.length, prevCount + count);
  state.visibleCount = nextCount;

  const ctx = buildRenderContext();
  const chunk = lastFilteredPlugins.slice(prevCount, nextCount);
  grid.insertAdjacentHTML("beforeend", chunk.map((p) => renderCard(p, ctx)).join(""));

  const addedRows = [...grid.children]
    .slice(prevCount)
    .map((card) => card.querySelector(".mp-pill-row"))
    .filter(Boolean);
  clampCardPillRows(grid, addedRows);
  updateLoadMoreBar(nextCount, lastFilteredPlugins.length);
}

export function render() {
  renderAlerts();
  updateFilterControls();

  const ctx = buildRenderContext();
  const plugins = state.catalog.plugins || [];
  const updateCount = countPluginsWithUpdates(plugins, ctx.installsById);
  const installedCount = state.installed.length;
  const favCount = (state.prefs.favorites || []).length;

  document.getElementById("count-browse").textContent = String(plugins.length);
  document.getElementById("count-installed").textContent = String(installedCount);
  document.getElementById("count-updates").textContent = String(updateCount);
  document.getElementById("count-favorites").textContent = String(favCount);
  document.getElementById("catalog-meta").textContent = state.catalog.generatedAt
    ? `${plugins.length} verified plugins`
    : "Connecting...";

  for (const btn of document.querySelectorAll(".mp-tab")) {
    const active = btn.dataset.tab === state.tab;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  }

  const sig = getFilterSignature();
  if (sig !== lastFilterSignature) {
    lastFilterSignature = sig;
    state.visibleCount = PAGE_SIZE;
  }

  const filtered = getFilteredPlugins();
  lastFilteredPlugins = filtered;
  const grid = document.getElementById("plugin-grid");
  if (filtered.length === 0) {
    grid.innerHTML = `<div class="mp-empty">No plugins match the current filters.</div>`;
    updateLoadMoreBar(0, 0);
  } else {
    const visibleCount = Math.min(filtered.length, state.visibleCount || PAGE_SIZE);
    const visible = filtered.slice(0, visibleCount);
    grid.innerHTML = visible.map((p) => renderCard(p, ctx)).join("");
    clampCardPillRows(grid);
    updateLoadMoreBar(visibleCount, filtered.length);
  }
}
