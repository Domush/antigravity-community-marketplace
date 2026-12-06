import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import tar from "tar-stream";
import { computeContentTreeSha256, installPlugin } from "../server/lib/installer.mjs";
import {
  cleanupStageDeps,
  getStageDepsPaths,
  hasRuntimeDependencies,
  installRuntimeDependencies,
  installRuntimeDependenciesSync,
  NPM_INSTALL_ARGS,
  prepareStageWithDeps,
  resolveNpmInvocation,
} from "../server/lib/npm-deps.mjs";
import { cleanupOrphanedArtifacts } from "../server/lib/pending-diagnostics.mjs";
import { applyPendingUpdates } from "../server/lib/pending-updates.mjs";
import { stageSelfUpdate } from "../server/lib/self-update.mjs";
import { PluginStore } from "../server/lib/store.mjs";

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-npm-deps-"));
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

async function buildTarGz(fileMap, topDir = "domush-plugin-100") {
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
    if (req.url === "/pkg.tar.gz") {
      res.writeHead(200, { "Content-Type": "application/gzip" });
      res.end(tarBuffer);
      return;
    }
    res.writeHead(404);
    res.end("Not Found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}/pkg.tar.gz`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe("npm-deps unit helpers", () => {
  it("hasRuntimeDependencies detects runtime dependencies and rejects invalid inputs", async () => {
    await assert.rejects(() => hasRuntimeDependencies(""), TypeError);

    await withTempDir(async (tmp) => {
      const noPkgDir = path.join(tmp, "no-pkg");
      await fs.mkdir(noPkgDir);
      assert.equal(await hasRuntimeDependencies(noPkgDir), false);

      const devOnlyDir = path.join(tmp, "dev-only");
      await writeFiles(devOnlyDir, {
        "package.json": { name: "dev-only", devDependencies: { vite: "^6.0.0" }, dependencies: {} },
      });
      assert.equal(await hasRuntimeDependencies(devOnlyDir), false);

      const withDepsDir = path.join(tmp, "with-deps");
      await writeFiles(withDepsDir, {
        "package.json": { name: "with-deps", dependencies: { "tar-stream": "^3.1.7" } },
      });
      assert.equal(await hasRuntimeDependencies(withDepsDir), true);

      const badJsonDir = path.join(tmp, "bad-json");
      await writeFiles(badJsonDir, { "package.json": "{bad" });
      await assert.rejects(() => hasRuntimeDependencies(badJsonDir), /Failed to parse package\.json/);
    });
  });

  it("resolveNpmInvocation resolves standalone node.exe and npm-cli.js on Windows", () => {
    const nodeExe = "C:\\Program Files\\nodejs\\node.exe";
    const npmCli = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
    const existing = new Set([nodeExe, npmCli]);

    const inv = resolveNpmInvocation({
      execPath: "C:\\Users\\test\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe",
      env: { PATH: "C:\\Program Files\\nodejs" },
      platform: "win32",
      existsSyncFn: (p) => existing.has(p),
      statSyncFn: () => ({ isFile: () => true }),
    });

    assert.equal(inv.command, nodeExe);
    assert.deepEqual(inv.args, [npmCli, ...NPM_INSTALL_ARGS]);
    assert.equal(inv.shell, false);
    assert.equal(inv.envOverrides, null);
  });

  it("resolveNpmInvocation falls back to npm.cmd/npm when npm-cli.js is unavailable", () => {
    const winInv = resolveNpmInvocation({
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      env: {},
      platform: "win32",
      existsSyncFn: (p) => p === "C:\\Program Files\\nodejs\\node.exe",
      statSyncFn: () => ({ isFile: () => true }),
    });
    assert.equal(winInv.command, "npm.cmd");
    assert.equal(winInv.shell, true);

    const posixInv = resolveNpmInvocation({
      execPath: "/usr/bin/node",
      env: {},
      platform: "linux",
      existsSyncFn: () => false,
    });
    assert.equal(posixInv.command, "npm");
    assert.equal(posixInv.shell, false);
  });

  it("installRuntimeDependenciesSync and installRuntimeDependencies propagate errors clearly", async () => {
    assert.throws(
      () =>
        installRuntimeDependenciesSync("C:\\plugin", {
          spawnSyncFn: () => ({ status: 1, stdout: "", stderr: "ERR! 404 Not Found" }),
        }),
      /exited with status 1: ERR! 404 Not Found/
    );

    await assert.rejects(
      () => installRuntimeDependencies(""),
      TypeError
    );

    await assert.rejects(
      () =>
        installRuntimeDependencies("/tmp/plugin", {
          spawnFn: () => {
            const child = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            queueMicrotask(() => {
              child.stderr.emit("data", "network unreachable");
              child.emit("close", 1, null);
            });
            return child;
          },
        }),
      /exited with status 1: network unreachable/
    );

    await installRuntimeDependencies("/tmp/plugin", {
      spawnFn: () => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        queueMicrotask(() => child.emit("close", 0, null));
        return child;
      },
    });
  });

  it("prepareStageWithDeps keeps stageDir pristine and reuses prepared dir on retry", async () => {
    await withTempDir(async (tmp) => {
      const stageDir = path.join(tmp, ".plugin.install.a1b2c3.tmp");
      await writeFiles(stageDir, {
        "plugin.json": { name: "dep-plugin", version: "1.0.0" },
        "package.json": { name: "dep-plugin", dependencies: { "tar-stream": "^3.1.7" } },
      });

      const originalHash = await computeContentTreeSha256(stageDir);
      let installCalls = 0;

      const first = await prepareStageWithDeps(stageDir, {
        installDepsFn: async (dir) => {
          installCalls += 1;
          await writeFiles(dir, { "node_modules/tar-stream/index.js": "// installed\n" });
        },
      });

      assert.equal(installCalls, 1);
      assert.equal(first.sourceDir, getStageDepsPaths(stageDir).preparedDir);
      assert.equal(await computeContentTreeSha256(stageDir), originalHash);

      const second = await prepareStageWithDeps(stageDir, {
        installDepsFn: async () => {
          installCalls += 1;
        },
      });
      assert.equal(installCalls, 1);
      assert.equal(second.sourceDir, first.sourceDir);

      await cleanupStageDeps(stageDir);
      await assert.rejects(() => fs.access(first.preparedDir));
    });
  });
});

describe("installPlugin + applyPendingUpdates dependency installation", () => {
  it("installs dependencies for immediate installs and skips zero-dependency plugins", async () => {
    await withTempDir(async (tmp) => {
      const wsRoot = path.join(tmp, "ws");
      const withDepsFiles = {
        "plugin.json": { name: "with-deps", version: "1.0.0" },
        "package.json": { name: "with-deps", dependencies: { zod: "^3.24.0" } },
        "server/index.mjs": "import 'zod';\n",
      };
      const expectedHash = await hashFileMap(withDepsFiles);
      const tarGz = await buildTarGz(withDepsFiles);

      let depsRuns = 0;
      await withTarballServer(tarGz, async (tarballUrl) => {
        const res = await installPlugin({
          pluginEntry: {
            id: "Domush/with-deps",
            pluginName: "with-deps",
            version: "1.0.0",
            release: { sha: "a".repeat(40), tarballUrl, contentTreeSha256: expectedHash },
            security: { capabilities: [] },
          },
          denylist: { blockedRepos: [], blockedShas: [] },
          scope: "project",
          workspaceRoot: wsRoot,
          installDepsFn: async (dir) => {
            depsRuns += 1;
            await writeFiles(dir, { "node_modules/zod/index.js": "// zod\n" });
          },
        });

        assert.equal(depsRuns, 1);
        const installedDep = await fs.readFile(
          path.join(res.installPath, "node_modules", "zod", "index.js"),
          "utf8"
        );
        assert.equal(installedDep, "// zod\n");
      });

      const noDepsFiles = {
        "plugin.json": { name: "no-deps", version: "1.0.0" },
        "README.md": "# No deps\n",
      };
      const noDepsHash = await hashFileMap(noDepsFiles);
      const noDepsTar = await buildTarGz(noDepsFiles);
      let noDepsRuns = 0;

      await withTarballServer(noDepsTar, async (tarballUrl) => {
        await installPlugin({
          pluginEntry: {
            id: "Domush/no-deps",
            pluginName: "no-deps",
            version: "1.0.0",
            release: { sha: "b".repeat(40), tarballUrl, contentTreeSha256: noDepsHash },
            security: { capabilities: [] },
          },
          denylist: { blockedRepos: [], blockedShas: [] },
          scope: "project",
          workspaceRoot: wsRoot,
          installDepsFn: async () => {
            noDepsRuns += 1;
          },
        });
      });
      assert.equal(noDepsRuns, 0);
    });
  });

  it("handles self-update & still_locked retries without breaking contentTreeSha256", async () => {
    await withTempDir(async (tmp) => {
      const wsRoot = path.join(tmp, "ws");
      const dataDir = path.join(tmp, "data");
      const stageRoot = path.join(dataDir, "pending-stages");
      const store = new PluginStore(dataDir);
      await store.init();

      const liveDir = path.join(wsRoot, ".agents", "plugins", "domush--agy-community-marketplace");
      await writeFiles(liveDir, {
        "plugin.json": { name: "agy-community-marketplace", version: "1.0.10" },
        "node_modules/tar-stream/index.js": "// old\n",
      });

      const vNext = {
        "plugin.json": { name: "agy-community-marketplace", version: "1.0.11" },
        "package.json": {
          name: "antigravity-community-marketplace",
          version: "1.0.11",
          dependencies: { "tar-stream": "^3.1.7" },
        },
        "sidecars/marketplace/server.mjs": "// v1.0.11\n",
      };
      const expectedHash = await hashFileMap(vNext);
      const tarGz = await buildTarGz(vNext);

      await withTarballServer(tarGz, async (tarballUrl) => {
        const rawIndex = {
          plugins: [
            {
              id: "Domush/antigravity-community-marketplace",
              pluginName: "agy-community-marketplace",
              version: "1.0.11",
              release: { sha: "c".repeat(40), tarballUrl, contentTreeSha256: expectedHash },
              security: { capabilities: ["network_outbound"] },
            },
          ],
        };

        const staged = await stageSelfUpdate({
          rawIndex,
          denylist: { blockedRepos: [], blockedShas: [] },
          selfRootDir: liveDir,
          activeRoot: wsRoot,
          pendingStageRoot: stageRoot,
          getPluginsDirFn: (scope, root) =>
            scope === "project" ? path.join(root, ".agents", "plugins") : path.join(tmp, "global"),
          installPluginFn: installPlugin,
        });

        await store.upsertPendingUpdate(staged.pendingUpdate);

        let installDepsCalls = 0;
        let moveCalls = 0;
        const fakeDepsInstaller = async (dir) => {
          installDepsCalls += 1;
          await writeFiles(dir, { "node_modules/tar-stream/index.js": "// v1.0.11 dep\n" });
        };

        // First attempt hits EBUSY on moveDirFn -> still_locked, prepared .deps kept
        const lockedOutcome = await applyPendingUpdates({
          store,
          installDepsFn: fakeDepsInstaller,
          moveDirFn: async () => {
            moveCalls += 1;
            const err = new Error("locked");
            err.code = "EBUSY";
            throw err;
          },
        });

        assert.equal(lockedOutcome.stillLocked.length, 1);
        assert.equal(installDepsCalls, 1);
        assert.equal(moveCalls, 1);

        // cleanupOrphanedArtifacts must preserve both stageDir and .deps while pending
        const cleanupDuringPending = await cleanupOrphanedArtifacts({
          store,
          orphanMaxAgeMs: 0,
          logger: null,
        });
        assert.equal(cleanupDuringPending.removedStages, 0);

        // Second attempt succeeds without re-running installDepsFn
        const appliedOutcome = await applyPendingUpdates({
          store,
          installDepsFn: fakeDepsInstaller,
        });

        assert.equal(appliedOutcome.applied.length, 1);
        assert.equal(installDepsCalls, 1);

        const newDep = await fs.readFile(
          path.join(liveDir, "node_modules", "tar-stream", "index.js"),
          "utf8"
        );
        assert.equal(newDep, "// v1.0.11 dep\n");

        const remainingStages = await fs.readdir(stageRoot);
        assert.deepEqual(remainingStages, []);
      });
    });
  });

  it("preserves live install when npm install fails during applyPendingUpdates", async () => {
    await withTempDir(async (tmp) => {
      const wsRoot = path.join(tmp, "ws");
      const dataDir = path.join(tmp, "data");
      const stageRoot = path.join(dataDir, "pending-stages");
      const store = new PluginStore(dataDir);
      await store.init();

      const liveDir = path.join(wsRoot, ".agents", "plugins", "domush--dep-plugin");
      await writeFiles(liveDir, {
        "plugin.json": { name: "dep-plugin", version: "1.0.0" },
        "node_modules/pkg/index.js": "// working v1\n",
      });

      const v2 = {
        "plugin.json": { name: "dep-plugin", version: "2.0.0" },
        "package.json": { name: "dep-plugin", dependencies: { pkg: "^2.0.0" } },
      };
      const expectedHash = await hashFileMap(v2);
      const tarGz = await buildTarGz(v2);

      await withTarballServer(tarGz, async (tarballUrl) => {
        const staged = await installPlugin({
          pluginEntry: {
            id: "Domush/dep-plugin",
            pluginName: "dep-plugin",
            version: "2.0.0",
            release: { sha: "d".repeat(40), tarballUrl, contentTreeSha256: expectedHash },
            security: { capabilities: [] },
          },
          denylist: { blockedRepos: [], blockedShas: [] },
          scope: "project",
          workspaceRoot: wsRoot,
          pendingStageRoot: stageRoot,
          forcePendingRestart: true,
        });
        await store.upsertPendingUpdate(staged.pendingUpdate);

        const outcome = await applyPendingUpdates({
          store,
          logger: { error: () => {} },
          installDepsFn: async () => {
            throw new Error("npm registry offline");
          },
        });

        assert.equal(outcome.failed.length, 1);
        assert.match(outcome.failed[0].reason, /npm registry offline/);
        const liveDep = await fs.readFile(path.join(liveDir, "node_modules", "pkg", "index.js"), "utf8");
        assert.equal(liveDep, "// working v1\n");
        const pendingAfter = await store.getPendingUpdates();
        assert.equal(pendingAfter.length, 1);
      });
    });
  });
});
