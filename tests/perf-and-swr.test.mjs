import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildSigningTranscript,
  computeKeyId,
  RegistryCatalog,
} from "../server/lib/catalog.mjs";
import { computeContentTreeSha256, getPluginsDir } from "../server/lib/installer.mjs";
import { scanInstalledPlugins } from "../server/lib/scanner-local.mjs";
import { createMarketplaceService } from "../server/lib/service.mjs";
import { PluginStore } from "../server/lib/store.mjs";
import { state } from "../ui/src/helpers.js";
import { buildRenderContext, clampCardPillRows, renderCard } from "../ui/src/render.js";

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-perf-swr-"));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function makeKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  return {
    keyId: computeKeyId(publicKey),
    publicPem: publicKey.export({ type: "spki", format: "pem" }),
    privateKey,
  };
}

function signDoc(fileName, data, keypair, signedAt) {
  const rawBytes = Buffer.from(JSON.stringify(data, null, 2) + "\n", "utf8");
  const sha256 = crypto.createHash("sha256").update(rawBytes).digest("hex");
  const transcript = buildSigningTranscript({ file: fileName, signedAt, rawBytes });
  const signature = crypto.sign(null, transcript, keypair.privateKey).toString("base64");
  const sigBytes = Buffer.from(
    JSON.stringify({ schemaVersion: 1, alg: "Ed25519", keyId: keypair.keyId, file: fileName, signedAt, sha256, signature }, null, 2) + "\n",
    "utf8"
  );
  return { rawBytes, sigBytes };
}

describe("scanner-local fast paths and maxFiles bounding", () => {
  it("skips tree hashing when slim catalog has no contentTreeSha256 or runtime env dirs exist, while preserving Tier 2 origin match", async () => {
    await withTempDir(async (tmp) => {
      const store = new PluginStore(path.join(tmp, "data"));
      await store.init();
      const wsRoot = path.join(tmp, "ws");
      const pluginDir = path.join(getPluginsDir("project", wsRoot, { enabled: true }), "vct-local");
      await fs.mkdir(path.join(pluginDir, ".venv", "lib"), { recursive: true });
      await fs.mkdir(path.join(pluginDir, ".git"), { recursive: true });
      await fs.writeFile(path.join(pluginDir, "plugin.json"), JSON.stringify({ name: "vct-local", version: "1.0.0" }));
      await fs.writeFile(path.join(pluginDir, ".git", "config"), '[remote "origin"]\n\turl = https://github.com/acme/vct.git\n');
      for (let i = 0; i < 10; i++) {
        await fs.writeFile(path.join(pluginDir, ".venv", "lib", `f${i}.py`), `print(${i})\n`);
      }

      // Slim v2 catalog (no release.contentTreeSha256)
      const slimMatches = (
        await scanInstalledPlugins({
          store,
          workspaceRoot: wsRoot,
          catalogPlugins: [{ id: "acme/vct", name: "VCT", pluginName: "vct-local", version: "1.2.0" }],
        })
      ).filter((p) => p.scope === "project");
      assert.equal(slimMatches.length, 1);
      assert.equal(slimMatches[0].matchTier, "repo_origin");
      assert.equal(slimMatches[0].contentTreeSha256, null);

      // Catalog WITH contentTreeSha256, but .venv present -> still skips hashing and falls through to Tier 2
      const runtimeSkipMatches = (
        await scanInstalledPlugins({
          store,
          workspaceRoot: wsRoot,
          catalogPlugins: [{
            id: "acme/vct",
            name: "VCT",
            pluginName: "vct-local",
            version: "1.2.0",
            release: { sha: "a".repeat(40), contentTreeSha256: "b".repeat(64) },
          }],
        })
      ).filter((p) => p.scope === "project");
      assert.equal(runtimeSkipMatches.length, 1);
      assert.equal(runtimeSkipMatches[0].matchTier, "repo_origin");
      assert.equal(runtimeSkipMatches[0].contentTreeSha256, null);

      // Direct maxFiles check
      assert.equal(await computeContentTreeSha256(pluginDir, { excludeDotGit: true, maxFiles: 3 }), null);
      assert.equal(typeof (await computeContentTreeSha256(pluginDir, { excludeDotGit: true })), "string");
    });
  });
});

describe("RegistryCatalog stale-while-revalidate & single-pass bootstrap", () => {
  it("returns verified stale cache immediately and finishes background revalidation cleanly", async () => {
    const kp = makeKeypair();
    await withTempDir(async (tmp) => {
      const store = new PluginStore(path.join(tmp, "data"));
      await store.init();

      let currentIndex = signDoc(
        "index-v2.json",
        { schemaVersion: 2, generatedAt: "2026-12-13T00:00:00Z", plugins: [{ id: "acme/one", name: "One", version: "1.0.0" }] },
        kp,
        "2026-12-13T00:00:01Z"
      );
      let currentDeny = signDoc(
        "denylist.json",
        { schemaVersion: 1, updatedAt: "2026-12-13T00:00:00Z", blockedRepos: [], blockedShas: [] },
        kp,
        "2026-12-13T00:00:01Z"
      );
      let delayMs = 0;

      const server = http.createServer(async (req, res) => {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        const map = {
          "/index-v2.json": currentIndex.rawBytes,
          "/index-v2.json.sig": currentIndex.sigBytes,
          "/denylist.json": currentDeny.rawBytes,
          "/denylist.json.sig": currentDeny.sigBytes,
        };
        const body = map[req.url];
        if (!body) { res.writeHead(404); res.end(); return; }
        const etag = `"${crypto.createHash("sha256").update(body).digest("hex").slice(0, 12)}"`;
        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, { ETag: etag });
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json", ETag: etag });
        res.end(body);
      });

      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      const { port } = server.address();
      try {
        const catalog = new RegistryCatalog(`http://127.0.0.1:${port}`, store, {
          trustedPublicKeys: { [kp.keyId]: kp.publicPem },
          requireSignatures: true,
        });
        const service = createMarketplaceService({ catalog, store, clientVersion: "1.1.1" });

        // Warm cache
        await service.getBootstrap({ forceRefresh: true });

        // Expire soft TTL in etags.json and add artificial server delay
        const meta = await catalog.loadMeta();
        for (const entry of Object.values(meta)) entry.fetchedAt = Date.now() - 10 * 60 * 1000;
        await store.writeJsonAtomic(catalog.etagsPath, meta);
        delayMs = 200;

        // SWR bootstrap returns immediately without waiting 200ms
        const t0 = performance.now();
        const boot1 = await service.getBootstrap({});
        const elapsed = performance.now() - t0;
        assert.ok(elapsed < 150, `Expected SWR bootstrap < 150ms, got ${elapsed}ms`);
        assert.equal(boot1.structuredContent.revalidating, true);

        // Background revalidation sees 304 Not Modified -> changed: false
        const check1 = await service.checkUpdates({ ifRevalidating: true });
        assert.equal(check1.structuredContent.changed, false);

        // Update registry upstream and expire TTL again
        currentIndex = signDoc(
          "index-v2.json",
          { schemaVersion: 2, generatedAt: "2026-12-13T01:00:00Z", plugins: [{ id: "acme/one", name: "One", version: "1.1.0" }] },
          kp,
          "2026-12-13T01:00:01Z"
        );
        const meta2 = await catalog.loadMeta();
        for (const entry of Object.values(meta2)) entry.fetchedAt = Date.now() - 10 * 60 * 1000;
        await store.writeJsonAtomic(catalog.etagsPath, meta2);

        const boot2 = await service.getBootstrap({});
        assert.equal(boot2.structuredContent.index.plugins[0].version, "1.0.0");
        assert.equal(boot2.structuredContent.revalidating, true);

        const check2 = await service.checkUpdates({ ifRevalidating: true });
        assert.equal(check2.structuredContent.changed, true);
        assert.equal(check2.structuredContent.bootstrap.index.plugins[0].version, "1.1.0");
      } finally {
        await new Promise((r) => server.close(r));
      }
    });
  });
});

describe("UI batched clampCardPillRows & pre-indexed renderCard", () => {
  it("batches all offsetTop reads before hidden writes across multiple cards", () => {
    const ops = [];
    const makeRow = (tops) => ({
      children: tops.map((top, idx) => {
        let isHidden = false;
        return {
          dataset: {},
          get offsetTop() {
            ops.push(`read:${top}:${idx}`);
            return top;
          },
          get hidden() {
            return isHidden;
          },
          set hidden(v) {
            ops.push(`write:${v}:${idx}`);
            isHidden = v;
          },
        };
      }),
    });

    const rows = [makeRow([0, 0, 24, 24, 48]), makeRow([0, 0, 24, 24, 48])];
    clampCardPillRows({ querySelectorAll: () => rows });

    const firstWriteIdx = ops.findIndex((o) => o.startsWith("write:"));
    const lastReadIdx = ops.findLastIndex((o) => o.startsWith("read:"));
    assert.ok(firstWriteIdx > lastReadIdx, `Expected all reads before writes, ops=${JSON.stringify(ops)}`);
    assert.equal(rows[0].children[4].hidden, true);
    assert.equal(rows[1].children[4].hidden, true);
  });

  it("produces identical card HTML with and without pre-indexed render context", () => {
    const prev = { prefs: state.prefs, installed: state.installed, pendingUpdates: state.pendingUpdates, author: state.author };
    try {
      state.prefs = { favorites: ["acme/demo"], hidden: [] };
      state.installed = [{ id: "acme/demo", slug: "acme--demo", scope: "global", enabled: true, version: "1.0.0", matchTier: "managed" }];
      state.pendingUpdates = [];
      state.author = "";
      const plugin = {
        id: "acme/demo",
        name: "Demo",
        summary: "Test card",
        author: { login: "acme" },
        version: "1.0.0",
        stats: { stars: 5 },
        security: { riskTier: "low", capabilities: ["fs_read_workspace"] },
      };
      assert.equal(renderCard(plugin, buildRenderContext()), renderCard(plugin));
    } finally {
      Object.assign(state, prev);
    }
  });
});
