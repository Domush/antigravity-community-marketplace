import {
  esc,
  getRevokedInstalls,
  getSelfUpdateInfo,
  state,
} from "./helpers.js";

// ---------------------------------------------------------------------------
// Header Controls & Top Alerts
// ---------------------------------------------------------------------------
export function populateCategoryDropdown() {
  const select = document.getElementById("filter-category");
  const categories = new Set();
  for (const p of state.catalog.plugins || []) {
    for (const c of p.categories || []) categories.add(c);
  }
  const prev = state.category;
  select.innerHTML = `<option value="all">All Categories</option>` +
    [...categories]
      .sort()
      .map((c) => `<option value="${esc(c)}">${esc(c)}</option>`)
      .join("");
  select.value = categories.has(prev) ? prev : "all";
  state.category = select.value;
}

export function populateProjectSelector() {
  const select = document.getElementById("project-select");
  const roots = [...new Set([...state.workspaceRoots, state.activeProjectRoot].filter(Boolean))];
  if (roots.length === 0) {
    select.innerHTML = `<option value="">None selected</option>`;
    return;
  }
  select.innerHTML = roots
    .map((r) => {
      const label = r.split(/[\\/]/).filter(Boolean).slice(-2).join("/") || r;
      return `<option value="${esc(r)}" title="${esc(r)}">${esc(label)}</option>`;
    })
    .join("");
  select.value = state.activeProjectRoot;
}

export function renderAlerts() {
  const el = document.getElementById("alerts");
  const parts = [];

  for (const { install, rule } of getRevokedInstalls()) {
    parts.push(`
      <div class="mp-alert mp-alert-danger">
        <div>
          <strong>Security Alert:</strong> Installed plugin <code>${esc(install.id)}</code> (${esc(install.scope)})
          was revoked by the registry denylist: ${esc(rule.reason)}
        </div>
        <div class="mp-alert-actions">
          <button type="button" class="mp-btn mp-btn-danger" data-revoke-uninstall="${esc(install.slug)}" data-scope="${esc(install.scope)}">
            Uninstall Now
          </button>
        </div>
      </div>
    `);
  }

  const selfUpdate = getSelfUpdateInfo();
  if (selfUpdate && (!state.dismissedSelfUpdate || selfUpdate.unsupported)) {
    const installKind =
      selfUpdate.isGitRepo && selfUpdate.isSymlink
        ? "symlinked git repository"
        : selfUpdate.isGitRepo
          ? "git repository"
          : selfUpdate.isSymlink
            ? "symlink"
            : null;
    const devWarning =
      selfUpdate.canSelfUpdate && installKind
        ? `<div class="mp-alert-warning-note"><strong>Warning:</strong> Marketplace is currently installed as a ${esc(installKind)}. Updating will replace it with the downloaded release package.</div>`
        : "";
    const primaryAction = selfUpdate.canSelfUpdate
      ? `<button type="button" class="mp-btn mp-btn-primary" data-self-update ${state.selfUpdateBusy ? "disabled" : ""}>${state.selfUpdateBusy ? "Staging Update..." : "Update Now"}</button>`
      : `<button type="button" class="mp-btn mp-btn-primary" data-open-url="${esc(selfUpdate.releaseUrl)}">Get Update &nearr;</button>`;
    parts.push(`
      <div class="mp-alert ${selfUpdate.unsupported ? "mp-alert-danger" : "mp-alert-info"}">
        <div>
          <strong>Marketplace Update Available (v${esc(state.clientVersion)} &rarr; v${esc(selfUpdate.latestVersion)}):</strong>
          ${esc(selfUpdate.notes || "A newer version of Community Plugin Marketplace is available.")}
          ${devWarning}
        </div>
        <div class="mp-alert-actions">
          ${primaryAction}
          ${
            selfUpdate.unsupported
              ? ""
              : `<button type="button" class="mp-btn" data-dismiss-self-update>Dismiss</button>`
          }
        </div>
      </div>
    `);
  }

  if ((state.pendingUpdates || []).length > 0) {
    const listHtml = state.pendingUpdates
      .map((u) => `<code>${esc(u.id)}</code> (v${esc(u.version)}, ${esc(u.scope)})`)
      .join(", ");
    parts.push(`
      <div class="mp-alert mp-alert-warning">
        <div>
          <strong>Restart Antigravity App to finish update:</strong> ${listHtml}
          ${state.pendingUpdates.length === 1 ? "is" : "are"} staged and will update automatically on restart.
        </div>
        <div class="mp-alert-actions">
          <button type="button" class="mp-btn" data-cancel-pending title="Discard staged update files and cancel pending restart">Cancel Update</button>
        </div>
      </div>
    `);
  } else if (state.requiresReload) {
    parts.push(`
      <div class="mp-alert mp-alert-warning">
        <div>
          Plugin files updated on disk. Reload Antigravity App to activate added or removed MCP servers and hooks.
        </div>
        <button type="button" class="mp-btn" data-dismiss-reload>Dismiss</button>
      </div>
    `);
  }

  if (state.errorMessage) {
    parts.push(`
      <div class="mp-alert mp-alert-danger">
        <div>${esc(state.errorMessage)}</div>
        <button type="button" class="mp-btn" data-dismiss-error>Dismiss</button>
      </div>
    `);
  }

  el.innerHTML = parts.join("");
}
