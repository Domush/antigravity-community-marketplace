import fs from "node:fs/promises";
import path from "node:path";
import { isSelfMarketplacePlugin } from "./self-filter.mjs";

function sameDir(a, b) {
  if (!a || !b) return false;
  const resolvedA = path.resolve(a);
  const resolvedB = path.resolve(b);
  return process.platform === "win32"
    ? resolvedA.toLowerCase() === resolvedB.toLowerCase()
    : resolvedA === resolvedB;
}

/**
 * Inspect the running marketplace's own install directory and match it against
 * the raw registry index to determine self-update eligibility and git/symlink status.
 */
export async function inspectSelfInstall({ rawIndex, selfRootDir, activeRoot, getPluginsDirFn }) {
  const selfEntry = (rawIndex?.plugins || []).find((p) => isSelfMarketplacePlugin(p)) || null;
  const resolvedSelfRoot = selfRootDir ? path.resolve(selfRootDir) : null;

  let scope = null;
  let slug = null;
  let isGitRepo = false;
  let isSymlink = false;

  if (resolvedSelfRoot) {
    const parentDir = path.dirname(resolvedSelfRoot);
    const globalDir = getPluginsDirFn("global", undefined, { enabled: true });
    const projectDir = activeRoot ? getPluginsDirFn("project", activeRoot, { enabled: true }) : null;

    if (sameDir(parentDir, globalDir)) {
      scope = "global";
      slug = path.basename(resolvedSelfRoot);
    } else if (projectDir && sameDir(parentDir, projectDir)) {
      scope = "project";
      slug = path.basename(resolvedSelfRoot);
    }

    const [hasGit, linkStat] = await Promise.all([
      fs.access(path.join(resolvedSelfRoot, ".git")).then(() => true, () => false),
      fs.lstat(resolvedSelfRoot).then((st) => st.isSymbolicLink(), () => false),
    ]);
    isGitRepo = hasGit;
    isSymlink = linkStat;
  }

  return {
    canSelfUpdate: Boolean(selfEntry && scope && slug),
    id: selfEntry?.id || null,
    latestVersion: selfEntry?.version || rawIndex?.marketplaceClient?.latestVersion || null,
    scope,
    slug,
    installPath: resolvedSelfRoot,
    isGitRepo,
    isSymlink,
  };
}

/**
 * Validate and stage a self-update for the running marketplace plugin.
 * Always forces pending_restart so running server/UI files are never overwritten in-place.
 */
export async function stageSelfUpdate({
  rawIndex,
  denylist,
  selfRootDir,
  activeRoot,
  pendingStageRoot,
  getPluginsDirFn,
  installPluginFn,
  hydrateEntryFn = null,
}) {
  const rawSelfEntry = (rawIndex?.plugins || []).find((p) => isSelfMarketplacePlugin(p));
  if (!rawSelfEntry) {
    throw new Error("Marketplace entry not found in registry index.");
  }
  const selfEntry = hydrateEntryFn ? await hydrateEntryFn(rawSelfEntry) : rawSelfEntry;
  const selfInfo = await inspectSelfInstall({
    rawIndex,
    selfRootDir,
    activeRoot,
    getPluginsDirFn,
  });
  if (!selfInfo.scope || !selfInfo.slug) {
    throw new Error(
      "Marketplace is not installed inside a managed plugins directory; update manually."
    );
  }

  return installPluginFn({
    pluginEntry: selfEntry,
    denylist,
    scope: selfInfo.scope,
    workspaceRoot: activeRoot,
    replaceSlug: selfInfo.slug,
    replaceEnabled: true,
    pendingStageRoot,
    forcePendingRestart: true,
  });
}
