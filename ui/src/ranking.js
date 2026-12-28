const TIER_MULTIPLIERS = {
  low: 1.0,
  elevated: 0.9,
  high: 0.72,
  unverified: 0.55,
};

const DEFAULT_MISSING_FINDINGS_PENALTY = 8;
const MAX_FINDING_PENALTY = 24;
const MAX_COMBINED_SECURITY_PENALTY = 38;
const CAPABILITY_PENALTIES = {
  prompt_injection_suspect: 15,
  telemetry_tracking: 12,
  unpinned_remote_runtime: 6,
  contains_minified: 4,
  credential_access: 4,
  dynamic_code_exec: 4,
};

function toNonNegCount(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Compute a bounded 0-100 organic ranking score (M1_exp_s45) balancing base
 * quality (floor, stars, smooth 120-day recency, npm adoption, UI/release
 * completeness) multiplied by security risk tier and exponential decay over
 * capped finding and capability penalties.
 */
export function computeDefaultScore(
  plugin,
  { nowMs = Date.now(), hasIcon = null, isTaggedRelease = null } = {}
) {
  if (!plugin || typeof plugin !== "object") {
    return 0;
  }

  const stars = toNonNegCount(plugin.stats?.stars);
  const starsScore = Math.min(32, (Math.log10(stars + 1) / Math.log10(5001)) * 32);

  const updatedRaw = plugin.stats?.pushedAt || plugin.release?.publishedAt || "";
  const updatedMs = Date.parse(updatedRaw);
  const daysSinceUpdate = Number.isNaN(updatedMs)
    ? 365
    : Math.max(0, (nowMs - updatedMs) / 86_400_000);
  const recencyScore = 30 * Math.exp(-daysSinceUpdate / 120);

  let npmScore = 0;
  if (plugin.npm && typeof plugin.npm.pkg === "string" && plugin.npm.pkg.trim()) {
    const downloads = toNonNegCount(plugin.npm.weeklyDownloads);
    npmScore = 4 + Math.min(14, (Math.log10(downloads + 1) / 5) * 14);
  }

  const tier = plugin.security?.riskTier;
  const tierMult = Object.hasOwn(TIER_MULTIPLIERS, tier)
    ? TIER_MULTIPLIERS[tier]
    : TIER_MULTIPLIERS.unverified;

  const fc = plugin.security?.findingCounts;
  let findingPenalty = DEFAULT_MISSING_FINDINGS_PENALTY;
  if (fc && typeof fc === "object" && !Array.isArray(fc)) {
    const critCount = toNonNegCount(fc.critical);
    const highCount = toNonNegCount(fc.high);
    const medCount = toNonNegCount(fc.medium);
    const lowCount = toNonNegCount(fc.low);
    findingPenalty = Math.min(
      MAX_FINDING_PENALTY,
      critCount * 10 +
        Math.log2(1 + highCount) * 3 +
        Math.log2(1 + medCount) * 1 +
        Math.log2(1 + lowCount) * 0.25
    );
  }

  const caps = new Set(Array.isArray(plugin.security?.capabilities) ? plugin.security.capabilities : []);
  let capPenalty = 0;
  for (const [cap, weight] of Object.entries(CAPABILITY_PENALTIES)) {
    if (caps.has(cap)) capPenalty += weight;
  }

  const securityPenalty = Math.min(MAX_COMBINED_SECURITY_PENALTY, findingPenalty + capPenalty);

  const sidebarBonus = plugin.surface?.hasSidebarUi ? 4 : 0;
  const iconPresent = hasIcon ?? Boolean(plugin.iconUrl);
  const iconBonus = iconPresent ? 2 : 0;

  const ref = plugin.release?.ref;
  const hasTaggedRef =
    typeof ref === "string" && ref.trim().length > 0 && !/^(main|master)$/i.test(ref.trim());
  const tagged =
    isTaggedRelease ??
    (typeof plugin.hasRelease === "boolean" ? plugin.hasRelease : hasTaggedRef);
  const releaseBonus = tagged ? 2 : 0;

  const baseQuality =
    12 +
    starsScore +
    recencyScore +
    npmScore +
    sidebarBonus +
    iconBonus +
    releaseBonus;
  const total = baseQuality * tierMult * Math.exp(-securityPenalty / 45);
  const clamped = Math.max(0, Math.min(100, total));
  return Math.round(clamped * 100) / 100;
}

/**
 * Sort plugins in-place using the registry's default "Recommended" order:
 * descending live weighted score, stars, and name.
 */
export function sortPluginsRecommended(plugins, { nowMs = Date.now() } = {}) {
  const scoreMap = new Map();
  for (const p of plugins) {
    scoreMap.set(p, computeDefaultScore(p, { nowMs }));
  }
  return plugins.sort((a, b) => {
    const scoreDiff = (scoreMap.get(b) ?? 0) - (scoreMap.get(a) ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    const starDiff = (b?.stats?.stars || 0) - (a?.stats?.stars || 0);
    if (starDiff !== 0) return starDiff;
    return String(a?.name || "").localeCompare(String(b?.name || ""));
  });
}
