import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import tar from "tar-stream";
import { computeContentTreeSha256, installPlugin } from "../server/lib/installer.mjs";
import { applyPendingUpdates, spawnShutdownSwapWorker } from "../server/lib/pending-updates.mjs";
import { inspectSelfInstall } from "../server/lib/self-update.mjs";
import { createMarketplaceService } from "../server/lib/service.mjs";
import { PluginStore } from "../server/lib/store.mjs";
import { getSelfUpdateInfo, state } from "../ui/src/helpers.js";

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-self-update-"));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function writeFiles(rootDir, fileMap) {
  for (const [relPath, content] of Object.entries(fileMap)) {
    const abs = path.join(rootDir, ...relPath.split("/"));
    await fs.mkdir(path.dirname(abs), { recursive: true });
    const body = typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n";
    await fs.writeFile(abs, body, "utf8");
  }
}

async function buildTarGz(fileMap, topDir = "domush-marketplace-109") {
  const pack = tar.pack();
  const gzip = zlib.createGzip();
  const chunks = [];
  const finished = new Promise((resolve, reject) => {
    gzip.on("data", (c) => chunks.push(c));
    gzip.on("end", () => resolve(Buffer.concat(chunks)));
    gzip.on("error", reject);
    pack.on("error", reject);
  });
  pack.pipe(gzip);
  for (const [relPath, content] of Object.entries(fileMap)) {
    const body = typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n";
    pack.entry({ name: `${topDir}/${relPath}`, type: "file" }, body);
  }
  pack.finalize();
  return finished;
}

async function hashFileMap(fileMap) {
  return withTempDir(async (dir) => {
    await writeFiles(dir, fileMap);
    return computeContentTreeSha256(dir);
  });
}

async function withTarballServer(tarBuffer, fn) {
  const server = http.createServer((req, res) => {
    if (req.url === "/self.tar.gz") {
      res.writeHead(200, { "Content-Type": "application/gzip" });
      res.end(tarBuffer);
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}/self.tar.gz`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe("marketplace self-update via queued update system", () => {
  it("forcePendingRestart stages verified tarball without calling moveDirFn", async () => {
    await withTempDir(async (tmpDir) => {
      const wsRoot = path.join(tmpDir, "ws");
      const stageRoot = path.join(tmpDir, "data", "pending-stages");
      const liveDir = path.join(wsRoot, ".agents", "plugins", "domush--agy-community-marketplace");
      await writeFiles(liveDir, {
        "plugin.json": { name: "agy-community-marketplace", version: "1.0.8" },
      });

      const vNext = {
        "plugin.json": { name: "agy-community-marketplace", version: "1.0.9" },
        "server/index.mjs": "// v1.0.9\n",
      };
      const expectedHash = await hashFileMap(vNext);
      const tarGz = await buildTarGz(vNext);

      let moveCalled = false;
      await withTarballServer(tarGz, async (tarballUrl) => {
        const res = await installPlugin({
          pluginEntry: {
            id: "Domush/antigravity-community-marketplace",
            pluginName: "agy-community-marketplace",
            version: "1.0.9",
            release: { sha: "b".repeat(40), tarballUrl, contentTreeSha256: expectedHash },
            security: { capabilities: ["network_outbound"] },
          },
          denylist: { blockedRepos: [], blockedShas: [] },
          scope: "project",
          workspaceRoot: wsRoot,
          pendingStageRoot: stageRoot,
          forcePendingRestart: true,
          moveDirFn: async () => {
            moveCalled = true;
          },
        });

        assert.equal(moveCalled, false);
        assert.equal(res.status, "pending_restart");
        assert.equal(res.pendingUpdate.version, "1.0.9");

        const liveManifest = JSON.parse(await fs.readFile(path.join(liveDir, "plugin.json"), "utf8"));
        assert.equal(liveManifest.version, "1.0.8");
      });
    });
  });

  it("inspectSelfInstall detects project install, .git repo, and symlink status", async () => {
    await withTempDir(async (tmpDir) => {
      const wsRoot = path.join(tmpDir, "ws");
      const pluginsDir = path.join(wsRoot, ".agents", "plugins");
      const gitSelfDir = path.join(pluginsDir, "antigravity-community-marketplace");
      await writeFiles(gitSelfDir, {
        "plugin.json": { name: "agy-community-marketplace", version: "1.0.8" },
      });
      await fs.mkdir(path.join(gitSelfDir, ".git"), { recursive: true });

      const rawIndex = {
        marketplaceClient: { latestVersion: "1.0.9" },
        plugins: [
          {
            id: "Domush/antigravity-community-marketplace",
            pluginName: "agy-community-marketplace",
            version: "1.0.9",
            release: { sha: "c".repeat(40), tarballUrl: "https://example.com/t.tgz", contentTreeSha256: "d".repeat(64) },
          },
        ],
      };

      const info = await inspectSelfInstall({
        rawIndex,
        selfRootDir: gitSelfDir,
        activeRoot: wsRoot,
        getPluginsDirFn: (scope, root) =>
          scope === "project" ? path.join(root, ".agents", "plugins") : path.join(tmpDir, "global"),
      });

      assert.equal(info.canSelfUpdate, true);
      assert.equal(info.scope, "project");
      assert.equal(info.slug, "antigravity-community-marketplace");
      assert.equal(info.isGitRepo, true);
      assert.equal(info.isSymlink, false);

      const linkDir = path.join(pluginsDir, "agy-community-marketplace-link");
      const targetDir = path.join(tmpDir, "repo-checkout");
      await fs.mkdir(targetDir, { recursive: true });
      await fs.symlink(targetDir, linkDir, process.platform === "win32" ? "junction" : "dir");

      const linkInfo = await inspectSelfInstall({
        rawIndex,
        selfRootDir: linkDir,
        activeRoot: wsRoot,
        getPluginsDirFn: (scope, root) =>
          scope === "project" ? path.join(root, ".agents", "plugins") : path.join(tmpDir, "global"),
      });
      assert.equal(linkInfo.isSymlink, true);
      assert.equal(linkInfo.canSelfUpdate, true);
    });
  });

  it("service.selfUpdate stages update, migrates legacy slug, and guards toggle/uninstall", async () => {
    await withTempDir(async (tmpDir) => {
      const store = new PluginStore(path.join(tmpDir, "data"));
      const wsRoot = path.join(tmpDir, "ws");
      const legacySelfDir = path.join(wsRoot, ".agents", "plugins", "antigravity-community-marketplace");
      await writeFiles(legacySelfDir, {
        "plugin.json": { name: "agy-community-marketplace", version: "1.0.8" },
      });

      const vNext = {
        "plugin.json": { name: "agy-community-marketplace", version: "1.0.9" },
        "server/index.mjs": "// v1.0.9\n",
      };
      const expectedHash = await hashFileMap(vNext);
      const tarGz = await buildTarGz(vNext);

      await withTarballServer(tarGz, async (tarballUrl) => {
        const rawIndex = {
          schemaVersion: 1,
          marketplaceClient: { latestVersion: "1.0.9", releaseUrl: "https://github.com/Domush/antigravity-community-marketplace/releases" },
          plugins: [
            {
              id: "Domush/antigravity-community-marketplace",
              name: "Community Plugins",
              pluginName: "agy-community-marketplace",
              version: "1.0.9",
              release: { sha: "e".repeat(40), tarballUrl, contentTreeSha256: expectedHash },
              security: { capabilities: ["network_outbound"] },
            },
          ],
        };

        let watcherSpawned = false;
        const service = createMarketplaceService({
          catalog: {
            getIndex: async () => rawIndex,
            getDenylist: async () => ({ blockedRepos: [], blockedShas: [] }),
          },
          store,
          clientVersion: "1.0.8",
          selfRootDir: legacySelfDir,
          resolveWorkspaceRoots: async () => [wsRoot],
          spawnPendingWatcher: () => {
            watcherSpawned = true;
            return true;
          },
        });

        const bootstrap = await service.getBootstrap({ workspaceRoot: wsRoot });
        assert.equal(bootstrap.structuredContent.index.plugins.length, 0);
        assert.equal(bootstrap.structuredContent.selfUpdate.canSelfUpdate, true);
        assert.equal(bootstrap.structuredContent.selfUpdate.slug, "antigravity-community-marketplace");

        await assert.rejects(
          () => service.togglePlugin({ slug: "agy-community-marketplace", scope: "project", enabled: false, workspaceRoot: wsRoot }),
          /Cannot disable/
        );
        await assert.rejects(
          () => service.uninstallPlugin({ slug: "agy-community-marketplace", scope: "project", workspaceRoot: wsRoot }),
          /Cannot uninstall/
        );

        const res = await service.executeTool("mp_self_update", { workspaceRoot: wsRoot }, { workspaceRoots: [wsRoot] });
        assert.equal(watcherSpawned, true);
        assert.equal(res.structuredContent.pendingRestart, true);
        assert.equal(res.structuredContent.pendingUpdate.slug, "domush--agy-community-marketplace");
        assert.equal(res.structuredContent.pendingUpdate.legacySlug, "antigravity-community-marketplace");

        const applied = await applyPendingUpdates({ store });
        assert.equal(applied.applied.length, 1);
        const migratedManifest = JSON.parse(
          await fs.readFile(path.join(wsRoot, ".agents", "plugins", "domush--agy-community-marketplace", "plugin.json"), "utf8")
        );
        assert.equal(migratedManifest.version, "1.0.9");
      });
    });
  });

  it("UI getSelfUpdateInfo merges selfUpdate status and hides banner once staged", () => {
    const prevCatalog = state.catalog;
    const prevClientVersion = state.clientVersion;
    const prevSelfUpdate = state.selfUpdate;
    const prevPending = state.pendingUpdates;
    try {
      state.clientVersion = "1.0.8";
      state.catalog = {
        marketplaceClient: { latestVersion: "1.0.9", releaseUrl: "https://example.com/releases" },
        plugins: [],
      };
      state.selfUpdate = {
        canSelfUpdate: true,
        id: "Domush/antigravity-community-marketplace",
        latestVersion: "1.0.9",
        isGitRepo: true,
        isSymlink: false,
      };
      state.pendingUpdates = [];

      const info = getSelfUpdateInfo();
      assert.equal(info.canSelfUpdate, true);
      assert.equal(info.isGitRepo, true);
      assert.equal(info.latestVersion, "1.0.9");

      state.pendingUpdates = [{ id: "Domush/antigravity-community-marketplace", version: "1.0.9", scope: "global" }];
      assert.equal(getSelfUpdateInfo(), null);
    } finally {
      state.catalog = prevCatalog;
      state.clientVersion = prevClientVersion;
      state.selfUpdate = prevSelfUpdate;
      state.pendingUpdates = prevPending;
    }
  });

  it("spawnShutdownSwapWorker sets safe cwd on fallback spawn", async () => {
    await withTempDir(async (tmpDir) => {
      const store = new PluginStore(tmpDir);
      await store.upsertPendingUpdate({
        id: "Domush/antigravity-community-marketplace",
        slug: "domush--agy-community-marketplace",
        scope: "global",
        version: "1.0.9",
        sha: "a".repeat(40),
        contentTreeSha256: "b".repeat(64),
        stageDir: path.join(tmpDir, "stage"),
        finalDir: path.join(tmpDir, "final"),
        stagedAt: new Date().toISOString(),
      });

      let capturedOpts = null;
      spawnShutdownSwapWorker({
        dataDir: tmpDir,
        platform: "linux",
        spawnFn: (_exec, _args, opts) => {
          capturedOpts = opts;
          return { pid: 1234, unref() {} };
        },
      });
      assert.equal(capturedOpts.cwd, path.resolve(tmpDir));
    });
  });
});
