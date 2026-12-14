/**
 * Merge full provenance, repository, and security metadata from a fetched detail
 * shard onto a slim index-v2 entry so installer, release-notes, and drawer
 * routines receive complete metadata.
 */
export function hydratePluginEntry(pluginEntry, detail = null) {
  if (!pluginEntry || typeof pluginEntry !== "object") return pluginEntry;
  const repoUrl =
    detail?.repoUrl ||
    pluginEntry.repoUrl ||
    (typeof pluginEntry.id === "string" && pluginEntry.id.includes("/")
      ? `https://github.com/${pluginEntry.id}`
      : undefined);
  const release = detail?.release || pluginEntry.release;
  const capabilities =
    detail?.securityReport?.capabilities || pluginEntry.security?.capabilities || [];
  const findingCounts =
    detail?.securityReport?.findingCounts || pluginEntry.security?.findingCounts;

  return {
    ...pluginEntry,
    ...(repoUrl ? { repoUrl } : {}),
    ...(detail?.license || pluginEntry.license
      ? { license: detail?.license || pluginEntry.license }
      : {}),
    ...(detail?.minAppVersion !== undefined
      ? { minAppVersion: detail.minAppVersion }
      : detail?.manifest?.minAppVersion !== undefined
        ? { minAppVersion: detail.manifest.minAppVersion }
        : {}),
    ...(detail?.pluginName && !pluginEntry.pluginName
      ? { pluginName: detail.pluginName }
      : detail?.manifest?.name && !pluginEntry.pluginName
        ? { pluginName: detail.manifest.name }
        : {}),
    ...(release ? { release } : {}),
    security: {
      ...(pluginEntry.security || {}),
      ...(detail?.securityReport?.riskTier ? { riskTier: detail.securityReport.riskTier } : {}),
      ...(findingCounts ? { findingCounts } : {}),
      capabilities,
    },
  };
}

/**
 * Hydrate only the subset of catalog entries matching `targetIds` using
 * ETag-cached detail fetches.
 */
export async function hydrateCatalogEntriesById(
  catalog,
  plugins = [],
  targetIds = new Set(),
  { force = false, staleWhileRevalidate = false } = {}
) {
  if (!Array.isArray(plugins) || targetIds.size === 0 || typeof catalog?.getPluginDetail !== "function") {
    return plugins;
  }
  const hydratedById = new Map();
  await Promise.all(
    plugins.map(async (p) => {
      const idKey = String(p?.id || "").toLowerCase();
      if (!targetIds.has(idKey)) return;
      if (p.release?.sha && p.release?.tarballUrl && p.release?.contentTreeSha256) {
        hydratedById.set(idKey, hydratePluginEntry(p, null));
        return;
      }
      try {
        const detail = await catalog.getPluginDetail(p, { force, staleWhileRevalidate });
        hydratedById.set(idKey, hydratePluginEntry(p, detail));
      } catch {
        hydratedById.set(idKey, hydratePluginEntry(p, null));
      }
    })
  );
  return plugins.map((p) => hydratedById.get(String(p?.id || "").toLowerCase()) || p);
}

/**
 * Hydrate a single entry from detail shards when release provenance is absent
 * on the slim catalog index.
 */
export async function resolveHydratedPluginEntry(catalog, pluginEntry) {
  if (pluginEntry?.release?.tarballUrl && pluginEntry?.release?.contentTreeSha256) {
    return hydratePluginEntry(pluginEntry, null);
  }
  if (typeof catalog?.getPluginDetail !== "function") {
    return hydratePluginEntry(pluginEntry, null);
  }
  const detail = await catalog.getPluginDetail(pluginEntry, { force: false });
  return hydratePluginEntry(pluginEntry, detail);
}

/**
 * Hydrate catalog entries matching any locally installed plugin IDs.
 */
export async function hydrateCatalogForInstalled(
  catalog,
  index,
  installed = [],
  { force = false, staleWhileRevalidate = false } = {}
) {
  const targetIds = new Set(
    (installed || [])
      .map((inst) => String(inst?.id || "").toLowerCase())
      .filter(Boolean)
  );
  const hydratedPlugins = await hydrateCatalogEntriesById(catalog, index?.plugins || [], targetIds, {
    force,
    staleWhileRevalidate,
  });
  return { ...index, plugins: hydratedPlugins };
}
