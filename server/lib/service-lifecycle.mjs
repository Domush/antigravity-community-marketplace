import fs from "node:fs/promises";
import path from "node:path";
import { getPluginsDir, installPlugin as installPluginArtifact } from "./installer.mjs";
import { cleanupStageDeps } from "./npm-deps.mjs";
import { applyPendingUpdates } from "./pending-updates.mjs";
import { stageSelfUpdate } from "./self-update.mjs";

export function createLifecycleHandlers({
  catalog,
  store,
  selfRootDir,
  resolveRoots,
  resolveHydratedEntry,
  spawnPendingWatcher,
}) {
  async function applyPending() {
    const denylist = await catalog.getDenylist({ force: false }).catch(() => null);
    const result = await applyPendingUpdates({ store, denylist });
    const pendingUpdates = await store.getPendingUpdates();
    return {
      text:
        result.applied.length > 0 && result.stillLocked.length === 0
          ? `Applied ${result.applied.length} staged update(s).`
          : result.stillLocked.length > 0
            ? `${result.stillLocked.length} staged update(s) are still locked by an active plugin process. Close Antigravity App completely to finish.`
            : "No staged updates pending.",
      structuredContent: {
        applied: result.applied,
        stillLocked: result.stillLocked,
        failed: result.failed,
        pendingUpdates,
        requiresReload: result.applied.length > 0,
      },
    };
  }

  async function cancelPending({ id, scope } = {}) {
    const current = await store.getPendingUpdates();
    const targetIdLower = id ? id.toLowerCase() : null;
    let cancelledCount = 0;

    for (const entry of current) {
      if (targetIdLower && String(entry.id || "").toLowerCase() !== targetIdLower) continue;
      if (scope && entry.scope !== scope) continue;
      const removedStages = await store.removePendingUpdate({
        finalDir: entry.finalDir,
        slug: entry.slug,
        scope: entry.scope,
        id: entry.id,
      });
      for (const stageDir of removedStages) {
        await cleanupStageDeps(stageDir);
        await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
      }
      cancelledCount += 1;
    }

    const pendingUpdates = await store.getPendingUpdates();
    return {
      text:
        cancelledCount > 0
          ? `Cancelled ${cancelledCount} pending plugin update(s).`
          : "No matching pending updates to cancel.",
      structuredContent: {
        cancelledCount,
        pendingUpdates,
      },
    };
  }

  async function selfUpdate({ workspaceRoot, workspaceRoots } = {}) {
    const [rawIndex, denylist, resolvedRoots] = await Promise.all([
      catalog.getIndex({ force: false }),
      catalog.getDenylist({ force: true }),
      resolveRoots(workspaceRoots),
    ]);
    const activeRoot = workspaceRoot || resolvedRoots[0];
    const record = await stageSelfUpdate({
      rawIndex,
      denylist,
      selfRootDir,
      activeRoot,
      pendingStageRoot: path.join(store.dataDir, "pending-stages"),
      getPluginsDirFn: getPluginsDir,
      installPluginFn: installPluginArtifact,
      hydrateEntryFn: resolveHydratedEntry,
    });

    await store.upsertPendingUpdate(record.pendingUpdate);
    spawnPendingWatcher({ dataDir: store.dataDir, watchPid: process.pid });
    return {
      text: `Staged marketplace self-update ${record.pendingUpdate.id}@${record.pendingUpdate.version} (${record.pendingUpdate.scope}). Restart Antigravity App to complete update.`,
      structuredContent: {
        pendingUpdate: record.pendingUpdate,
        pendingRestart: true,
        requiresReload: true,
      },
    };
  }

  return { applyPending, cancelPending, selfUpdate };
}
