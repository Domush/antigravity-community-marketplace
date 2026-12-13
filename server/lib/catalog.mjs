import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  buildSigningTranscript,
  computeKeyId,
  DEFAULT_TRUSTED_PUBLIC_KEYS,
  SignatureVerificationError,
  USER_AGENT,
  verifySignedArtifact,
} from "./catalog-verify.mjs";

const SOFT_TTL_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;

export {
  buildSigningTranscript,
  computeKeyId,
  DEFAULT_TRUSTED_PUBLIC_KEYS,
  SignatureVerificationError,
  USER_AGENT,
  verifySignedArtifact,
};

export class RegistryCatalog {
  constructor(
    registryBaseUrl,
    store,
    { trustedPublicKeys = DEFAULT_TRUSTED_PUBLIC_KEYS, requireSignatures = true } = {}
  ) {
    this.baseUrl = registryBaseUrl.replace(/\/+$/, "");
    this.store = store;
    this.requireSignatures = requireSignatures;
    this.trustedKeysMap = new Map();

    for (const [declaredId, pem] of Object.entries(trustedPublicKeys || {})) {
      if (!pem || !String(pem).trim()) continue;
      const keyObj = crypto.createPublicKey({ key: pem, format: "pem" });
      const derivedId = computeKeyId(keyObj);
      if (declaredId !== derivedId) {
        throw new Error(`Trusted keyId mismatch: declared "${declaredId}" vs derived "${derivedId}".`);
      }
      this.trustedKeysMap.set(derivedId, keyObj);
    }

    this.etagsPath = path.join(store.cacheDir, "etags.json");
    this.indexCachePath = path.join(store.cacheDir, "index-v2.json");
    this.denylistCachePath = path.join(store.cacheDir, "denylist.json");
    this.inflight = new Map();
    this.backgroundTasks = new Map();
  }

  hasPendingRevalidations() {
    return this.backgroundTasks.size > 0;
  }

  async waitForRevalidations() {
    if (this.backgroundTasks.size === 0) return { changed: false };
    const results = await Promise.all([...this.backgroundTasks.values()]);
    return { changed: results.some((r) => Boolean(r?.changed)) };
  }

  _dedupeInflight(key, fn) {
    if (this.inflight.has(key)) return this.inflight.get(key);
    const p = Promise.resolve()
      .then(fn)
      .finally(() => {
        if (this.inflight.get(key) === p) this.inflight.delete(key);
      });
    this.inflight.set(key, p);
    return p;
  }

  _scheduleBackground(key, fn) {
    if (this.backgroundTasks.has(key)) return this.backgroundTasks.get(key);
    const task = this._dedupeInflight(key, fn)
      .then(
        (res) => ({ changed: Boolean(res && !res.notModified && !res.fromCache) }),
        (err) => {
          console.error(`[catalog] Background revalidation failed for ${key}: ${err.message}`);
          return { changed: false };
        }
      )
      .finally(() => {
        if (this.backgroundTasks.get(key) === task) this.backgroundTasks.delete(key);
      });
    this.backgroundTasks.set(key, task);
    return task;
  }

  async loadMeta() {
    return this.store.readJson(this.etagsPath, {});
  }

  async saveMetaEntry(key, patch) {
    return this.store.enqueue("etags", async () => {
      const meta = await this.loadMeta();
      meta[key] = { ...(meta[key] || {}), ...patch };
      await this.store.writeJsonAtomic(this.etagsPath, meta);
    });
  }

  async writeBufferAtomic(filePath, buf) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    await fs.writeFile(tmpPath, buf);
    await fs.rename(tmpPath, filePath);
  }

  async readVerifiedCache({ fileName, cachePath, docTimestampField }) {
    let rawBytes;
    try {
      rawBytes = await fs.readFile(cachePath);
    } catch (err) {
      if (err.code === "ENOENT") return null;
      throw err;
    }

    if (!this.requireSignatures) {
      return JSON.parse(rawBytes.toString("utf8"));
    }

    const sigRaw = await fs.readFile(`${cachePath}.sig`, "utf8").catch(() => null);
    if (!sigRaw) return null;

    const sigEnvelope = JSON.parse(sigRaw);
    const { parsed } = verifySignedArtifact({
      fileName,
      rawBytes,
      sigEnvelope,
      trustedKeysMap: this.trustedKeysMap,
      docTimestampField,
    });
    return parsed;
  }

  async fetchBufferWithTimeout(url, headers = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      const buf = res.status === 304 ? null : Buffer.from(await res.arrayBuffer());
      return { res, buf };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Fetch and cryptographically verify index.json or denylist.json with ETag caching.
   */
  async fetchSignedJson({
    key,
    fileName,
    cachePath,
    docTimestampField,
    fallback,
    force = false,
    staleWhileRevalidate = false,
  }) {
    if (this.requireSignatures && this.trustedKeysMap.size === 0) {
      throw new SignatureVerificationError(
        "No trusted Ed25519 public keys configured in catalog.mjs."
      );
    }

    const meta = await this.loadMeta();
    const entry = meta[key] || {};

    let cachedVerified = null;
    try {
      cachedVerified = await this.readVerifiedCache({ fileName, cachePath, docTimestampField });
    } catch (err) {
      // Cached copy on disk was tampered with; force fresh verified download
      console.error(`[catalog] Cached ${fileName} failed verification (${err.message}); re-fetching.`);
      cachedVerified = null;
    }

    if (!force && cachedVerified && entry.fetchedAt && Date.now() - entry.fetchedAt < SOFT_TTL_MS) {
      return { data: cachedVerified, fromCache: true, notModified: false };
    }

    const runNetwork = () =>
      this._fetchSignedJsonNetwork({
        key,
        fileName,
        cachePath,
        docTimestampField,
        fallback,
        entry,
        cachedVerified,
      });

    if (!force && staleWhileRevalidate && cachedVerified) {
      this._scheduleBackground(key, runNetwork);
      return { data: cachedVerified, fromCache: true, notModified: false, revalidating: true };
    }

    return this._dedupeInflight(key, runNetwork);
  }

  async _fetchSignedJsonNetwork({
    key,
    fileName,
    cachePath,
    docTimestampField,
    fallback,
    entry,
    cachedVerified,
  }) {
    const baseHeaders = { Accept: "application/json", "User-Agent": USER_AGENT };
    const reqHeaders = { ...baseHeaders };
    const hasEtag = Boolean(entry.etag && cachedVerified);
    if (hasEtag) {
      reqHeaders["If-None-Match"] = entry.etag;
    }

    const dataUrl = `${this.baseUrl}/${fileName}`;
    const sigUrl = `${this.baseUrl}/${fileName}.sig`;
    const sigHeaders = { ...baseHeaders, "Cache-Control": "no-cache" };

    // Retry once if CDN serves a momentarily out-of-sync JSON + .sig pair right after Pages deploy
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const headersForAttempt =
          attempt === 1 ? reqHeaders : { ...baseHeaders, "Cache-Control": "no-cache" };
        const fetchSigParallel = this.requireSignatures && (attempt === 2 || !hasEtag);

        const [{ res, buf }, prefetchedSig] = await Promise.all([
          this.fetchBufferWithTimeout(dataUrl, headersForAttempt),
          fetchSigParallel
            ? this.fetchBufferWithTimeout(sigUrl, sigHeaders).catch((err) => ({ error: err }))
            : Promise.resolve(null),
        ]);

        if (res.status === 304 && cachedVerified) {
          await this.saveMetaEntry(key, { fetchedAt: Date.now() });
          return { data: cachedVerified, fromCache: true, notModified: true };
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} fetching ${fileName}`);
        }

        if (!this.requireSignatures) {
          const parsed = JSON.parse(buf.toString("utf8"));
          await this.writeBufferAtomic(cachePath, buf);
          await this.saveMetaEntry(key, {
            etag: res.headers.get("etag") || null,
            fetchedAt: Date.now(),
          });
          return { data: parsed, fromCache: false, notModified: false };
        }

        let sigPair = prefetchedSig;
        if (!sigPair) {
          sigPair = await this.fetchBufferWithTimeout(sigUrl, sigHeaders);
        } else if (sigPair.error) {
          throw sigPair.error;
        }

        const { res: sigRes, buf: sigBuf } = sigPair;
        if (!sigRes.ok) {
          throw new SignatureVerificationError(
            `Missing detached signature ${fileName}.sig (HTTP ${sigRes.status}).`
          );
        }

        let sigEnvelope;
        try {
          sigEnvelope = JSON.parse(sigBuf.toString("utf8"));
        } catch (err) {
          throw new SignatureVerificationError(`Malformed ${fileName}.sig JSON: ${err.message}`);
        }

        const { parsed, signedAtMs, docTimestampMs } = verifySignedArtifact({
          fileName,
          rawBytes: buf,
          sigEnvelope,
          trustedKeysMap: this.trustedKeysMap,
          minSignedAtMs: entry.verifiedSignedAtMs || 0,
          minDocTimestampMs: entry.verifiedDocTimestampMs || 0,
          docTimestampField,
        });

        // Persist exact verified raw bytes + .sig envelope atomically
        await this.writeBufferAtomic(`${cachePath}.sig`, sigBuf);
        await this.writeBufferAtomic(cachePath, buf);
        await this.saveMetaEntry(key, {
          etag: res.headers.get("etag") || null,
          fetchedAt: Date.now(),
          verifiedSignedAtMs: signedAtMs,
          verifiedDocTimestampMs: docTimestampMs,
        });

        return { data: parsed, fromCache: false, notModified: false };
      } catch (err) {
        if (err instanceof SignatureVerificationError) {
          if (attempt === 1 && /Digest mismatch|Invalid Ed25519/.test(err.message)) {
            await new Promise((r) => setTimeout(r, 1200));
            continue;
          }
          // Never fall back silently when cryptographic verification fails
          throw err;
        }
        // Network outage / timeout: serve last cryptographically verified local cache
        console.error(`[catalog] Network error fetching ${fileName}: ${err.message}`);
        if (cachedVerified) {
          return { data: cachedVerified, fromCache: true, staleError: err.message };
        }
        if (fallback !== undefined && !this.requireSignatures) {
          return { data: structuredClone(fallback), fromCache: false, staleError: err.message };
        }
        throw err;
      }
    }
  }

  async getIndex({ force = false, staleWhileRevalidate = false } = {}) {
    const res = await this.fetchSignedJson({
      key: "index-v2",
      fileName: "index-v2.json",
      cachePath: this.indexCachePath,
      docTimestampField: "generatedAt",
      force,
      staleWhileRevalidate,
    });
    return res.data;
  }

  async getDenylist({ force = false, staleWhileRevalidate = false } = {}) {
    const res = await this.fetchSignedJson({
      key: "denylist",
      fileName: "denylist.json",
      cachePath: this.denylistCachePath,
      docTimestampField: "updatedAt",
      force,
      staleWhileRevalidate,
    });
    return res.data;
  }

  /**
   * Detail shards remain ETag-cached; all install-critical fields (sha, tarballUrl,
   * contentTreeSha256, riskTier, capabilities) are already anchored in signed index.json.
   */
  async getPluginDetail(pluginEntry, { force = false, staleWhileRevalidate = false } = {}) {
    const detailPath = pluginEntry.detailPath || `plugins/${pluginEntry.id}.json`;
    if (
      detailPath.includes("..") ||
      detailPath.startsWith("/") ||
      !/^plugins\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.json$/.test(detailPath)
    ) {
      throw new Error(`Unsafe detailPath rejected: ${detailPath}`);
    }

    const key = `detail:${pluginEntry.id.toLowerCase()}`;
    const safeFile = pluginEntry.id.replace("/", "--").toLowerCase() + ".json";
    const cachePath = path.join(this.store.detailsCacheDir, safeFile);

    const meta = await this.loadMeta();
    const entry = meta[key] || {};
    const cached = await this.store.readJson(cachePath, null);

    if (!force && cached && entry.fetchedAt && Date.now() - entry.fetchedAt < SOFT_TTL_MS) {
      return cached;
    }

    const runNetwork = () =>
      this._fetchPluginDetailNetwork(pluginEntry, { key, detailPath, cachePath, entry, cached });

    if (!force && staleWhileRevalidate && cached) {
      this._scheduleBackground(key, runNetwork);
      return cached;
    }

    const res = await this._dedupeInflight(key, runNetwork);
    return res.data;
  }

  async _fetchPluginDetailNetwork(pluginEntry, { key, detailPath, cachePath, entry, cached }) {
    const headers = { Accept: "application/json", "User-Agent": USER_AGENT };
    if (entry.etag && cached) headers["If-None-Match"] = entry.etag;

    try {
      const { res, buf } = await this.fetchBufferWithTimeout(`${this.baseUrl}/${detailPath}`, headers);
      if (res.status === 304 && cached) {
        await this.saveMetaEntry(key, { fetchedAt: Date.now() });
        return { data: cached, fromCache: true, notModified: true };
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${detailPath}`);

      // Optional transitive integrity check if crawler includes detailSha256 in index-v2.json
      if (pluginEntry.detailSha256) {
        const actual = crypto.createHash("sha256").update(buf).digest("hex");
        if (actual !== pluginEntry.detailSha256) {
          throw new SignatureVerificationError(
            `Detail shard integrity mismatch for ${pluginEntry.id}.`
          );
        }
      }

      const data = JSON.parse(buf.toString("utf8"));
      await this.store.writeJsonAtomic(cachePath, data);
      await this.saveMetaEntry(key, { etag: res.headers.get("etag") || null, fetchedAt: Date.now() });
      return { data, fromCache: false, notModified: false };
    } catch (err) {
      if (err instanceof SignatureVerificationError) throw err;
      if (cached) return { data: cached, fromCache: true, notModified: true };
      throw err;
    }
  }
}
