import { spawn, spawnSync } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { isNodeExecutablePath, resolveWindowsNodeExecutable } from "./windows-process.mjs";

export const NPM_INSTALL_ARGS = Object.freeze([
  "install",
  "--omit=dev",
  "--no-audit",
  "--no-fund",
  "--ignore-scripts",
]);

const DEFAULT_NPM_INSTALL_TIMEOUT_MS = 120_000;
const MAX_NPM_OUTPUT_BYTES = 64 * 1024;

function appendBoundedOutput(current, chunk) {
  const next = current + String(chunk ?? "");
  return next.length > MAX_NPM_OUTPUT_BYTES ? next.slice(next.length - MAX_NPM_OUTPUT_BYTES) : next;
}

function buildSpawnEnv(env, inv) {
  const childEnv = { ...(env || {}) };
  if (inv.envOverrides) {
    Object.assign(childEnv, inv.envOverrides);
  } else if (isNodeExecutablePath(inv.command)) {
    delete childEnv.ELECTRON_RUN_AS_NODE;
  }
  return childEnv;
}

/**
 * Return true when a plugin directory contains a package.json with at least
 * one runtime dependency declared under `dependencies`.
 */
export async function hasRuntimeDependencies(pluginDir, { fsOps = fs } = {}) {
  if (typeof pluginDir !== "string" || pluginDir.trim().length === 0) {
    throw new TypeError("hasRuntimeDependencies requires a non-empty pluginDir string");
  }
  const pkgPath = path.join(pluginDir, "package.json");
  let raw;
  try {
    raw = await fsOps.readFile(pkgPath, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return false;
    throw new Error(`Failed to read package.json at ${pkgPath}: ${err.message}`);
  }

  let pkg;
  try {
    pkg = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Failed to parse package.json at ${pkgPath}: ${err.message}`);
  }

  const deps = pkg?.dependencies;
  return Boolean(deps && typeof deps === "object" && !Array.isArray(deps) && Object.keys(deps).length > 0);
}

/**
 * Locate `npm-cli.js` from `npm_execpath` or alongside the resolved Node binary.
 */
export function resolveNpmCliScript({
  execPath = process.execPath,
  env = process.env,
  platform = process.platform,
  existsSyncFn = fsSync.existsSync,
} = {}) {
  const execNpm = typeof env?.npm_execpath === "string" ? env.npm_execpath.trim() : "";
  if (execNpm && /\.(c|m)?js$/i.test(execNpm) && existsSyncFn(execNpm)) {
    return execNpm;
  }
  if (typeof execPath !== "string" || !execPath.trim()) {
    return null;
  }
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const nodeBinDir = pathApi.dirname(execPath);
  const candidates = [
    pathApi.join(nodeBinDir, "node_modules", "npm", "bin", "npm-cli.js"),
    pathApi.resolve(nodeBinDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  return candidates.find((candidate) => existsSyncFn(candidate)) || null;
}

/**
 * Resolve the command, arguments, and environment overrides needed to execute
 * `npm install --omit=dev --no-audit --no-fund --ignore-scripts` reliably across platforms.
 */
export function resolveNpmInvocation({
  execPath = process.execPath,
  env = process.env,
  platform = process.platform,
  existsSyncFn = fsSync.existsSync,
  statSyncFn = fsSync.statSync,
} = {}) {
  const resolvedNode =
    platform === "win32"
      ? resolveWindowsNodeExecutable({ execPath, env, existsSyncFn, statSyncFn })
      : execPath;
  const npmCli = resolveNpmCliScript({ execPath: resolvedNode, env, platform, existsSyncFn });

  if (npmCli && resolvedNode) {
    const needsElectronAsNode = !isNodeExecutablePath(resolvedNode);
    return {
      command: resolvedNode,
      args: [npmCli, ...NPM_INSTALL_ARGS],
      shell: false,
      envOverrides: needsElectronAsNode ? { ELECTRON_RUN_AS_NODE: "1" } : null,
    };
  }

  return {
    command: platform === "win32" ? "npm.cmd" : "npm",
    args: [...NPM_INSTALL_ARGS],
    shell: platform === "win32",
    envOverrides: null,
  };
}

/**
 * Synchronously install production npm dependencies into `targetDir` (used by the CLI).
 */
export function installRuntimeDependenciesSync(
  targetDir,
  {
    env = process.env,
    execPath = process.execPath,
    platform = process.platform,
    spawnSyncFn = spawnSync,
    timeoutMs = DEFAULT_NPM_INSTALL_TIMEOUT_MS,
  } = {}
) {
  if (typeof targetDir !== "string" || targetDir.trim().length === 0) {
    throw new TypeError("installRuntimeDependenciesSync requires a non-empty targetDir string");
  }
  const inv = resolveNpmInvocation({ execPath, env, platform });
  const result = spawnSyncFn(inv.command, inv.args, {
    cwd: targetDir,
    stdio: "pipe",
    encoding: "utf8",
    shell: inv.shell,
    windowsHide: true,
    timeout: timeoutMs,
    env: buildSpawnEnv(env, inv),
  });

  if (result.error) {
    throw new Error(`Failed to invoke npm to install runtime dependencies: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(
      `npm dependency installation exited with status ${result.status}${detail ? `: ${detail}` : ""}`
    );
  }
}

/**
 * Asynchronously install production npm dependencies into `targetDir`.
 */
export function installRuntimeDependencies(
  targetDir,
  {
    env = process.env,
    execPath = process.execPath,
    platform = process.platform,
    spawnFn = spawn,
    timeoutMs = DEFAULT_NPM_INSTALL_TIMEOUT_MS,
  } = {}
) {
  if (typeof targetDir !== "string" || targetDir.trim().length === 0) {
    return Promise.reject(
      new TypeError("installRuntimeDependencies requires a non-empty targetDir string")
    );
  }

  const inv = resolveNpmInvocation({ execPath, env, platform });

  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer = null;

    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };

    let child;
    try {
      child = spawnFn(inv.command, inv.args, {
        cwd: targetDir,
        stdio: ["ignore", "pipe", "pipe"],
        shell: inv.shell,
        windowsHide: true,
        env: buildSpawnEnv(env, inv),
      });
    } catch (err) {
      finish(new Error(`Failed to invoke npm to install runtime dependencies: ${err.message}`));
      return;
    }

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill?.();
        } catch {
          // Ignore kill failures on already-exited child
        }
        finish(new Error(`npm dependency installation timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
    }

    child.stdout?.on("data", (chunk) => {
      stdout = appendBoundedOutput(stdout, chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = appendBoundedOutput(stderr, chunk);
    });
    child.on("error", (err) => {
      finish(new Error(`Failed to invoke npm to install runtime dependencies: ${err.message}`));
    });
    child.on("close", (code, signal) => {
      if (code === 0) {
        finish();
        return;
      }
      const detail = (stderr || stdout || "").trim();
      const statusText = code !== null ? `status ${code}` : `signal ${signal}`;
      finish(
        new Error(
          `npm dependency installation exited with ${statusText}${detail ? `: ${detail}` : ""}`
        )
      );
    });
  });
}

/**
 * Return sibling directory paths used when preparing runtime dependencies for a staged plugin.
 */
export function getStageDepsPaths(stageDir) {
  return {
    preparedDir: `${stageDir}.deps`,
    buildingDir: `${stageDir}.deps.tmp`,
  };
}

/**
 * Remove any temporary or prepared dependency directories associated with `stageDir`.
 */
export async function cleanupStageDeps(stageDir, { fsOps = fs } = {}) {
  if (!stageDir) return;
  const { preparedDir, buildingDir } = getStageDepsPaths(stageDir);
  await fsOps.rm(buildingDir, { recursive: true, force: true }).catch(() => {});
  await fsOps.rm(preparedDir, { recursive: true, force: true }).catch(() => {});
}

/**
 * Prepare a dependency-installed swap directory without mutating the verified `stageDir`
 * so `contentTreeSha256` verification remains deterministic across retries.
 */
export async function prepareStageWithDeps(
  stageDir,
  {
    fsOps = fs,
    hasDepsFn = hasRuntimeDependencies,
    installDepsFn = installRuntimeDependencies,
  } = {}
) {
  const needsDeps = await hasDepsFn(stageDir, { fsOps });
  if (!needsDeps) {
    return { sourceDir: stageDir, preparedDir: null };
  }

  const { preparedDir, buildingDir } = getStageDepsPaths(stageDir);
  const alreadyPrepared = await fsOps.access(preparedDir).then(() => true, () => false);
  if (alreadyPrepared) {
    return { sourceDir: preparedDir, preparedDir };
  }

  await fsOps.rm(buildingDir, { recursive: true, force: true }).catch(() => {});
  try {
    await fsOps.cp(stageDir, buildingDir, { recursive: true, force: true });
    await installDepsFn(buildingDir);
    await fsOps.rename(buildingDir, preparedDir);
  } catch (err) {
    await fsOps.rm(buildingDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  return { sourceDir: preparedDir, preparedDir };
}
