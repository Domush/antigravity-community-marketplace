import fs from "node:fs/promises";
import path from "node:path";
import {
  hydrateCatalogForInstalled,
  hydratePluginEntry,
  resolveHydratedPluginEntry,
} from "./hydrate.mjs";
import {
  getPluginsDir,
  installPlugin as installPluginArtifact,
  setPluginEnabled,
  uninstallPlugin as uninstallPluginArtifact,
} from "./installer.mjs";
import { spawnShutdownSwapWorker } from "./pending-updates.mjs";
import { runPreflightChecks } from "./preflight.mjs";
import { fetchReleaseNotesSince } from "./release-notes.mjs";
import { detectLiveCollisions, scanInstalledPlugins } from "./scanner-local.mjs";
import { filterSelfFromCatalogIndex, isSelfMarketplacePlugin } from "./self-filter.mjs";
import { inspectSelfInstall } from "./self-update.mjs";
import { createLifecycleHandlers } from "./service-lifecycle.mjs";
import { compareSemver, parseSemver } from "./semver.mjs";
import {
  CLIENT_MANIFEST_PATH,
  createCatalogAndStore,
  DEFAULT_DATA_DIR,
  DEFAULT_REGISTRY_URL,
  loadClientVersion,
  loadTrustedPublicKeys,
  parseServerArgs,
  resolveDataDir,
  ROOT_DIR,
  summarizeStatus,
  TOOL_SCHEMAS,
  ToolValidationError,
  validateToolArgs,
} from "./service-config.mjs";

export {
  CLIENT_MANIFEST_PATH,
  createCatalogAndStore,
  DEFAULT_DATA_DIR,
  DEFAULT_REGISTRY_URL,
  loadClientVersion,
  loadTrustedPublicKeys,
  parseServerArgs,
  resolveDataDir,
  ROOT_DIR,
  summarizeStatus,
  TOOL_SCHEMAS,
  ToolValidationError,
};

export function createMarketplaceService({
  catalog,
  store,
  clientVersion,
  selfRootDir = ROOT_DIR,
  resolveWorkspaceRoots = async () => [],
  spawnPendingWatcher = spawnShutdownSwapWorker,
}) {
  if (!catalog || !store) {
    throw new TypeError("createMarketplaceService requires catalog and store instances.");
  }
  if (typeof clientVersion !== "string" || !clientVersion.trim()) {
    throw new TypeError("createMarketplaceService requires a non-empty clientVersion string.");
  }

  async function resolveRoots(overrideRoots) {
    if (Array.isArray(overrideRoots)) {
      return [...new Set(overrideRoots)];
    }
    const discovered = await resolveWorkspaceRoots();
    return Array.isArray(discovered) ? [...new Set(discovered)] : [];
  }

  async function hydrateForInstalled(index, installed, { force = false, staleWhileRevalidate = false } = {}) {
    return hydrateCatalogForInstalled(catalog, index, installed, { force, staleWhileRevalidate });
  }

  async function resolveHydratedEntry(pluginEntry) {
    return resolveHydratedPluginEntry(catalog, pluginEntry);
  }

  async function buildBootstrapPayload({
    workspaceRoot,
    workspaceRoots,
    force = false,
    staleWhileRevalidate = false,
  } = {}) {
    const [rawIndex, denylist, prefs, pendingUpdates, resolvedRoots] = await Promise.all([
      catalog.getIndex({ force, staleWhileRevalidate }),
      catalog.getDenylist({ force, staleWhileRevalidate }),
      store.getPrefs(),
      store.getPendingUpdates(),
      resolveRoots(workspaceRoots),
    ]);

    const baseIndex = filterSelfFromCatalogIndex(rawIndex);
    const activeRoot = workspaceRoot || resolvedRoots[0];
    const [installed, selfUpdate] = await Promise.all([
      scanInstalledPlugins({
        store,
        workspaceRoot: activeRoot,
        catalogPlugins: baseIndex.plugins || [],
      }),
      inspectSelfInstall({
        rawIndex,
        selfRootDir,
        activeRoot,
        getPluginsDirFn: getPluginsDir,
      }),
    ]);
    const index = await hydrateForInstalled(baseIndex, installed, { force, staleWhileRevalidate });
    const revalidating = !force && Boolean(catalog.hasPendingRevalidations?.());

    return {
      index,
      denylist,
      prefs,
      installed,
      pendingUpdates,
      workspaceRoots: resolvedRoots,
      clientVersion,
      selfUpdate,
      platform: process.platform,
      revalidating,
    };
  }

  async function getSummary({ initialQuery = "", tab = "browse" } = {}) {
    const [rawIndex, denylist, workspaceRoots] = await Promise.all([
      catalog.getIndex({ force: false, staleWhileRevalidate: true }),
      catalog.getDenylist({ force: false, staleWhileRevalidate: true }),
      resolveRoots(),
    ]);
    const baseIndex = filterSelfFromCatalogIndex(rawIndex);
    const installed = await scanInstalledPlugins({
      store,
      workspaceRoot: workspaceRoots[0],
      catalogPlugins: baseIndex.plugins || [],
    });
    const index = await hydrateForInstalled(baseIndex, installed, {
      force: false,
      staleWhileRevalidate: true,
    });
    const summary = summarizeStatus(index, denylist, installed);
    return {
      text:
        `Community Marketplace ready: ${summary.total} plugins, ${summary.installed} installed, ` +
        `${summary.updates} updates available` +
        (summary.revoked > 0 ? `, ${summary.revoked} SECURITY ALERTS.` : "."),
      structuredContent: { initialQuery, tab, summary },
    };
  }

  async function getBootstrap({ workspaceRoot, workspaceRoots, forceRefresh = false } = {}) {
    const force = Boolean(forceRefresh);
    const payload = await buildBootstrapPayload({
      workspaceRoot,
      workspaceRoots,
      force,
      staleWhileRevalidate: !force,
    });

    return {
      text: `Loaded ${payload.index.plugins?.length || 0} plugins.`,
      structuredContent: payload,
    };
  }

  async function checkUpdates({ workspaceRoot, workspaceRoots, ifRevalidating = false } = {}) {
    if (ifRevalidating) {
      if (!catalog.hasPendingRevalidations?.()) {
        return {
          text: "Catalog cache is up to date.",
          structuredContent: { refreshedAt: new Date().toISOString(), changed: false },
        };
      }
      const { changed } = await catalog.waitForRevalidations();
      if (!changed) {
        return {
          text: "Catalog cache is up to date.",
          structuredContent: { refreshedAt: new Date().toISOString(), changed: false },
        };
      }
      const bootstrap = await buildBootstrapPayload({
        workspaceRoot,
        workspaceRoots,
        force: false,
        staleWhileRevalidate: false,
      });
      const summary = summarizeStatus(bootstrap.index, bootstrap.denylist, bootstrap.installed);
      return {
        text: `Checked updates: ${summary.updates} updates available.`,
        structuredContent: {
          refreshedAt: new Date().toISOString(),
          changed: true,
          ...summary,
          bootstrap,
        },
      };
    }

    const bootstrap = await buildBootstrapPayload({
      workspaceRoot,
      workspaceRoots,
      force: true,
      staleWhileRevalidate: false,
    });
    const summary = summarizeStatus(bootstrap.index, bootstrap.denylist, bootstrap.installed);
    return {
      text: `Checked updates: ${summary.updates} updates available.`,
      structuredContent: {
        refreshedAt: new Date().toISOString(),
        changed: true,
        ...summary,
        bootstrap,
      },
    };
  }

  async function getPluginDetail({ id, workspaceRoot, workspaceRoots } = {}) {
    const index = filterSelfFromCatalogIndex(await catalog.getIndex({ force: false }));
    const pluginEntry = (index.plugins || []).find(
      (p) => p.id.toLowerCase() === id.toLowerCase()
    );
    if (!pluginEntry) {
      throw new Error(`Plugin not found in registry index: ${id}`);
    }

    const [detail, resolvedRoots] = await Promise.all([
      catalog.getPluginDetail(pluginEntry, { force: false }),
      resolveRoots(workspaceRoots),
    ]);
    const hydratedEntry = hydratePluginEntry(pluginEntry, detail);

    const installed = await scanInstalledPlugins({
      store,
      workspaceRoot: workspaceRoot || resolvedRoots[0],
      catalogPlugins: index.plugins || [],
    });

    const liveCollisions = detectLiveCollisions({
      candidateId: hydratedEntry.id,
      candidateCollisions: detail.collisions,
      installedPlugins: installed,
    });

    const matchingInstalls = installed.filter(
      (inst) => (inst.id || "").toLowerCase() === hydratedEntry.id.toLowerCase()
    );
    let oldestInstalledVersion = null;
    for (const inst of matchingInstalls) {
      if (parseSemver(inst.version) === null) continue;
      if (!oldestInstalledVersion || compareSemver(inst.version, oldestInstalledVersion) < 0) {
        oldestInstalledVersion = inst.version;
      }
    }

    const [preflight, sinceNotes] = await Promise.all([
      runPreflightChecks(detail),
      fetchReleaseNotesSince({
        pluginEntry: hydratedEntry,
        detail,
        installedVersion: oldestInstalledVersion,
        store,
      }),
    ]);

    const enrichedDetail = sinceNotes
      ? {
          ...detail,
          releaseNotesSinceInstalled: sinceNotes.markdown,
          releaseNotesVersions: sinceNotes.versions,
        }
      : detail;

    return {
      text: `Loaded audit detail for ${pluginEntry.id}.`,
      structuredContent: { detail: enrichedDetail, liveCollisions, preflight },
    };
  }

  async function installPlugin({ id, scope, workspaceRoot, replaceSlug, replaceEnabled = true }) {
    // Always revalidate denylist before installing so emergency revocations take effect immediately
    const [rawIndex, denylist] = await Promise.all([
      catalog.getIndex({ force: false }),
      catalog.getDenylist({ force: true }),
    ]);
    const index = filterSelfFromCatalogIndex(rawIndex);
    const pluginEntry = (index.plugins || []).find(
      (p) => p.id.toLowerCase() === id.toLowerCase()
    );
    if (!pluginEntry) {
      throw new Error(`Plugin not found in registry index: ${id}`);
    }

    const hydratedEntry = await resolveHydratedEntry(pluginEntry);
    const record = await installPluginArtifact({
      pluginEntry: hydratedEntry,
      denylist,
      scope,
      workspaceRoot,
      replaceSlug: replaceSlug || null,
      replaceEnabled,
      pendingStageRoot: path.join(store.dataDir, "pending-stages"),
    });

    if (record.status === "pending_restart") {
      await store.upsertPendingUpdate(record.pendingUpdate);
      spawnPendingWatcher({ dataDir: store.dataDir, watchPid: process.pid });
      return {
        text: `Staged update for ${record.pendingUpdate.id}@${record.pendingUpdate.version} (${record.pendingUpdate.scope}). Restart Antigravity App to complete installation.`,
        structuredContent: {
          pendingUpdate: record.pendingUpdate,
          pendingRestart: true,
          requiresReload: true,
        },
      };
    }

    const { migratedFrom, ...lockRecord } = record;
    if (migratedFrom) {
      await store.removeInstallRecord({
        slug: migratedFrom.slug,
        scope,
        installPath: migratedFrom.installPath,
      });
    }
    await store.upsertInstallRecord(lockRecord);
    await store.removePendingUpdate({
      finalDir: lockRecord.installPath,
      slug: lockRecord.slug,
      scope,
      id: lockRecord.id,
    });

    return {
      text: migratedFrom
        ? `Adopted ${record.id}@${record.version} into ${record.scope} scope (migrated "${migratedFrom.slug}" -> "${record.slug}").`
        : `Installed ${record.id}@${record.version} into ${record.scope} scope.`,
      structuredContent: {
        installed: lockRecord,
        migratedFrom: migratedFrom || null,
        pendingRestart: false,
        requiresReload: true,
      },
    };
  }

  async function togglePlugin({ slug, scope, enabled, workspaceRoot }) {
    if (isSelfMarketplacePlugin({ slug })) {
      throw new Error("Cannot disable or toggle the marketplace plugin itself.");
    }
    const moved = await setPluginEnabled({ slug, scope, workspaceRoot, enabled });
    await store.updateInstallEnabled({
      slug,
      scope,
      fromPath: moved.fromPath,
      installPath: moved.installPath,
      enabled,
    });
    return {
      text: `${enabled ? "Enabled" : "Disabled"} ${slug} (${scope}).`,
      structuredContent: { ...moved, requiresReload: true },
    };
  }

  async function uninstallPlugin({ slug, scope, enabled = true, workspaceRoot }) {
    if (isSelfMarketplacePlugin({ slug })) {
      throw new Error("Cannot uninstall the marketplace plugin from inside itself.");
    }
    const pluginsRoot = getPluginsDir(scope, workspaceRoot, { enabled });
    const expectedInstallPath = path.join(pluginsRoot, slug);
    const res = await uninstallPluginArtifact({ slug, scope, workspaceRoot, enabled });
    await store.removeInstallRecord({ slug, scope, installPath: expectedInstallPath });
    const removedStages = await store.removePendingUpdate({
      finalDir: expectedInstallPath,
      slug,
      scope,
    });
    for (const stageDir of removedStages) {
      await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    }

    return {
      text: `Uninstalled ${slug} (${scope}).`,
      structuredContent: { removed: res.removed, requiresReload: true },
    };
  }

  async function updatePrefs({ id, field, value }) {
    const prefs = await store.updatePref(id, field, value);
    return {
      text: `Updated ${field} for ${id}.`,
      structuredContent: { prefs },
    };
  }

  const { applyPending, cancelPending, selfUpdate } = createLifecycleHandlers({
    catalog,
    store,
    selfRootDir,
    resolveRoots,
    resolveHydratedEntry,
    spawnPendingWatcher,
  });

  async function executeTool(name, rawArgs = {}, { workspaceRoots } = {}) {
    const args = validateToolArgs(name, rawArgs);
    switch (name) {
      case "mp_get_bootstrap":
        return getBootstrap({ ...args, workspaceRoots });
      case "mp_check_updates":
        return checkUpdates({ ...args, workspaceRoots });
      case "mp_get_plugin_detail":
        return getPluginDetail({ ...args, workspaceRoots });
      case "mp_install_plugin":
        return installPlugin(args);
      case "mp_toggle_plugin":
        return togglePlugin(args);
      case "mp_uninstall_plugin":
        return uninstallPlugin(args);
      case "mp_update_prefs":
        return updatePrefs(args);
      case "mp_apply_pending_updates":
        return applyPending();
      case "mp_cancel_pending_updates":
        return cancelPending(args);
      case "mp_self_update":
        return selfUpdate({ ...args, workspaceRoots });
      default:
        throw new ToolValidationError(`Unknown marketplace tool: ${name}`);
    }
  }

  return {
    getSummary,
    getBootstrap,
    checkUpdates,
    getPluginDetail,
    installPlugin,
    togglePlugin,
    uninstallPlugin,
    updatePrefs,
    applyPending,
    cancelPending,
    selfUpdate,
    executeTool,
  };
}
