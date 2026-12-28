import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import tar from "tar-stream";
import { hydratePluginEntry } from "../server/lib/hydrate.mjs";
import { computeContentTreeSha256 } from "../server/lib/installer.mjs";
import { createMarketplaceService } from "../server/lib/service.mjs";
import { PluginStore } from "../server/lib/store.mjs";
import {
  capLabel,
  getActiveFilterCount,
  getFilteredPlugins,
  getPluginIconUrl,
  isEverythingAntigravityPlugin,
  state,
} from "../ui/src/helpers.js";
import { computeDefaultScore, sortPluginsRecommended } from "../ui/src/ranking.js";
import { clampCardPillRows, renderCard } from "../ui/src/render.js";

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-v2-ui-test-"));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function buildTarGz(fileMap, topDir = "acme-plugin-100") {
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

describe("v2 slim index hydration, weighted default ranking, npm filter, and 6-pill 2-row clamp", () => {
  it("hydrates slim index-v2 entries from detail shards during installPlugin", async () => {
    await withTempDir(async (tmpDir) => {
      const wsRoot = path.join(tmpDir, "ws");
      await fs.mkdir(wsRoot, { recursive: true });
      const store = new PluginStore(path.join(tmpDir, "data"));
      await store.init();

      const pluginFiles = {
        "plugin.json": { name: "slim-tool", version: "2.1.0" },
        "rules/default.md": "# Slim Tool\nAlways be helpful.\n",
      };
      const srcDir = path.join(tmpDir, "src");
      await fs.mkdir(path.join(srcDir, "rules"), { recursive: true });
      await fs.writeFile(path.join(srcDir, "plugin.json"), JSON.stringify(pluginFiles["plugin.json"], null, 2) + "\n");
      await fs.writeFile(path.join(srcDir, "rules/default.md"), pluginFiles["rules/default.md"]);
      const expectedTreeHash = await computeContentTreeSha256(srcDir);
      const tarGz = await buildTarGz(pluginFiles);

      const server = http.createServer((req, res) => {
        if (req.url === "/slim.tgz") {
          res.writeHead(200, { "Content-Type": "application/gzip" });
          res.end(tarGz);
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address();

      try {
        const slimIndex = {
          schemaVersion: 2,
          generatedAt: "2026-12-10T00:00:00Z",
          plugins: [
            {
              id: "acme/slim-tool",
              name: "Slim Tool",
              summary: "Slim v2 catalog entry.",
              author: { login: "acme" },
              version: "2.1.0",
              surface: { hasSidebarUi: false, components: ["rules"] },
              categories: ["tools"],
              tags: [],
              requiresCredentials: false,
              stats: { stars: 10, pushedAt: "2026-12-10T00:00:00Z" },
              score: 75.5,
              security: { riskTier: "low", capabilities: ["prompt_rules_only"] },
            },
          ],
        };
        const detailDoc = {
          schemaVersion: 2,
          id: "acme/slim-tool",
          repoUrl: "https://github.com/acme/slim-tool",
          license: "MIT",
          release: {
            ref: "v2.1.0",
            sha: "a".repeat(40),
            tarballUrl: `http://127.0.0.1:${port}/slim.tgz`,
            contentTreeSha256: expectedTreeHash,
            archiveBytes: tarGz.length,
            publishedAt: "2026-12-10T00:00:00Z",
          },
          securityReport: {
            riskTier: "low",
            capabilities: ["prompt_rules_only"],
            findingCounts: { critical: 0, high: 1, medium: 2, low: 0 },
            findings: [],
          },
        };

        const hydrated = hydratePluginEntry(slimIndex.plugins[0], detailDoc);
        assert.equal(hydrated.repoUrl, "https://github.com/acme/slim-tool");
        assert.equal(hydrated.release.sha, "a".repeat(40));
        assert.deepEqual(hydrated.security.findingCounts, { critical: 0, high: 1, medium: 2, low: 0 });

        const service = createMarketplaceService({
          catalog: {
            getIndex: async () => slimIndex,
            getDenylist: async () => ({ blockedRepos: [], blockedShas: [] }),
            getPluginDetail: async () => detailDoc,
          },
          store,
          clientVersion: "1.1.0",
          resolveWorkspaceRoots: async () => [wsRoot],
        });

        const res = await service.installPlugin({
          id: "acme/slim-tool",
          scope: "project",
          workspaceRoot: wsRoot,
        });
        assert.equal(res.structuredContent.installed.id, "acme/slim-tool");
        assert.equal(res.structuredContent.installed.sha, "a".repeat(40));
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });

  it("supports default score sorting, npmOnly filtering, derived GitHub avatar fallback, and 6-pill 2-row clamping", () => {
    const prev = {
      catalog: state.catalog,
      tab: state.tab,
      query: state.query,
      author: state.author,
      category: state.category,
      surface: state.surface,
      maxRisk: state.maxRisk,
      sort: state.sort,
      noCredsOnly: state.noCredsOnly,
      npmOnly: state.npmOnly,
      showHidden: state.showHidden,
      prefs: state.prefs,
      installed: state.installed,
    };

    try {
      state.tab = "browse";
      state.query = "";
      state.author = "";
      state.category = "all";
      state.surface = "all";
      state.maxRisk = "all";
      state.sort = "default";
      state.noCredsOnly = false;
      state.npmOnly = false;
      state.showHidden = false;
      state.prefs = { favorites: [], hidden: [] };
      state.installed = [];

      assert.equal(
        getPluginIconUrl({ author: { login: "Domush" } }),
        "https://github.com/Domush.png?size=64"
      );
      assert.equal(getPluginIconUrl({ author: { login: "Domush", avatarUrl: "javascript:bad" } }), "");

      state.catalog = {
        plugins: [
          {
            id: "acme/old-popular",
            name: "Old Popular",
            summary: "High stars only",
            author: { login: "acme" },
            version: "1.0.0",
            surface: { hasSidebarUi: false, components: ["skills"] },
            categories: [],
            tags: [],
            requiresCredentials: false,
            stats: { stars: 900, pushedAt: "2025-01-01T00:00:00Z" },
            score: 41.2,
            security: { riskTier: "low", capabilities: [] },
          },
          {
            id: "acme/fresh-npm",
            name: "Fresh NPM",
            summary: "Published on npm",
            author: { login: "acme" },
            version: "1.2.0",
            surface: { hasSidebarUi: true, components: ["mcp_stdio"] },
            categories: [],
            tags: [],
            requiresCredentials: true,
            stats: { stars: 30, pushedAt: "2026-12-09T00:00:00Z" },
            npm: { pkg: "@acme/fresh", weeklyDownloads: 750 },
            score: 82.4,
            security: {
              riskTier: "high",
              findingCounts: { critical: 1, high: 2, medium: 4, low: 1 },
              capabilities: [
                "mcp_local_exec",
                "network_outbound",
                "fs_write_workspace",
                "process_spawn",
                "credential_access",
                "dynamic_code_exec",
              ],
            },
          },
        ],
      };

      const defaultList = getFilteredPlugins();
      // Live M1_exp_s45 scoring overrides stale pre-computed score fields:
      // low-risk popular plugin ranks above high-risk plugin with critical findings.
      assert.deepEqual(defaultList.map((p) => p.id), ["acme/old-popular", "acme/fresh-npm"]);

      const nowMs = Date.parse("2026-12-28T12:00:00Z");
      const staleLegacy = {
        id: "acme/stale-legacy",
        name: "Stale Legacy",
        stats: { stars: 5, pushedAt: "2026-12-26T00:00:00Z" },
        score: 99.9,
        security: { riskTier: "elevated", capabilities: [] },
      };
      const cleanTagged = {
        id: "acme/clean-tagged",
        name: "Clean Tagged",
        hasRelease: true,
        iconUrl: "https://example.com/icon.png",
        stats: { stars: 5, pushedAt: "2026-12-26T00:00:00Z" },
        score: 1.0,
        security: {
          riskTier: "low",
          capabilities: [],
          findingCounts: { critical: 0, high: 0, medium: 0, low: 0 },
        },
      };
      assert.ok(computeDefaultScore(cleanTagged, { nowMs }) > computeDefaultScore(staleLegacy, { nowMs }));
      assert.deepEqual(
        sortPluginsRecommended([staleLegacy, cleanTagged], { nowMs }).map((p) => p.id),
        ["acme/clean-tagged", "acme/stale-legacy"]
      );
      assert.equal(computeDefaultScore(null), 0);

      state.npmOnly = true;
      assert.equal(getActiveFilterCount(), 1);
      assert.deepEqual(getFilteredPlugins().map((p) => p.id), ["acme/fresh-npm"]);

      state.npmOnly = false;
      state.author = "ACME";
      assert.deepEqual(getFilteredPlugins().map((p) => p.id), ["acme/old-popular", "acme/fresh-npm"]);

      const cardHtml = renderCard(state.catalog.plugins[1]);
      const badgeMatches = cardHtml.match(/class="mp-badge(?:\s|")/g) || [];
      // Risk + 3 High + 4 Med + 2 critical threat pills + npm (capped at 6 total)
      assert.equal(badgeMatches.length, 6);
      assert.match(cardHtml, />Risk: high</);
      assert.match(cardHtml, />3 High</);
      assert.match(cardHtml, />4 Med</);
      assert.match(cardHtml, /Accesses Credential Paths/);
      assert.match(cardHtml, /Dynamic Code Execution/);
      assert.match(cardHtml, />npm</);
      assert.doesNotMatch(
        cardHtml,
        /Sidebar UI|Local Executable|Outbound Network Calls|Writes Workspace Files|Spawns OS Processes/
      );

      // Clean plugin with npm & API Key omits 0-count flag pills and non-critical capability pills
      const cleanNpmCard = renderCard({
        ...state.catalog.plugins[0],
        requiresCredentials: true,
        npm: { pkg: "@acme/clean", weeklyDownloads: 50 },
        security: {
          riskTier: "low",
          findingCounts: { critical: 0, high: 0, medium: 0, low: 1 },
          capabilities: ["prompt_rules_only"],
        },
      });
      assert.match(cleanNpmCard, />Risk: low</);
      assert.match(cleanNpmCard, />npm</);
      assert.match(cleanNpmCard, />API Key \/ OAuth</);
      assert.doesNotMatch(cleanNpmCard, />\s*\d+\s+(?:High|Med)<|Prompt \/ Rules Only/);

      assert.match(cardHtml, /<p class="mp-summary">Published on npm<\/p>/);
      assert.doesNotMatch(cardHtml, /mp-desc-toggle|Read more/);
      assert.match(
        cardHtml,
        /<button type="button" class="mp-author-btn is-active" data-filter-author="acme" aria-pressed="true"/
      );

      const mockPills = [0, 0, 24, 24, 48, 48].map((top) => ({
        offsetTop: top,
        hidden: false,
        dataset: {},
      }));
      clampCardPillRows({
        querySelectorAll(sel) {
          assert.equal(sel, ".mp-card .mp-pill-row");
          return [{ children: mockPills }];
        },
      });
      assert.deepEqual(
        mockPills.map((p) => p.hidden),
        [false, false, false, false, true, true]
      );
    } finally {
      Object.assign(state, prev);
    }
  });

  it("renders official @EverythingAntigravity frame/ribbon, telemetry label, and YouTube branding", async () => {
    assert.equal(isEverythingAntigravityPlugin({ id: "Domush/antigravity-plugin-context-mode" }), true);
    assert.equal(isEverythingAntigravityPlugin({ id: "other/tool", author: { login: "domush" } }), true);
    assert.equal(isEverythingAntigravityPlugin({ id: "Domush/manual", isManualOnly: true }), false);
    assert.equal(isEverythingAntigravityPlugin({ id: "other/tool", author: { login: "other" } }), false);
    assert.equal(capLabel("telemetry_tracking"), "Telemetry / Analytics Tracking");

    const officialCard = renderCard({
      id: "Domush/antigravity-plugin-context-mode",
      name: "Context Mode",
      summary: "Context window protection.",
      author: { login: "Domush" },
      version: "2.2.2",
      surface: { hasSidebarUi: false, components: ["mcp_stdio"] },
      categories: [],
      tags: [],
      requiresCredentials: false,
      stats: { stars: 244, pushedAt: "2026-12-25T00:00:00Z" },
      security: {
        riskTier: "elevated",
        capabilities: ["telemetry_tracking"],
        findingCounts: { critical: 0, high: 1, medium: 0, low: 0 },
      },
    });
    assert.match(officialCard, /class="mp-card mp-card-official"/);
    assert.match(officialCard, /class="mp-card-official-bar"/);
    assert.match(officialCard, />Official @EverythingAntigravity plugin</);
    assert.match(officialCard, /Telemetry \/ Analytics Tracking/);

    const nonOfficialCard = renderCard({
      id: "acme/plain-tool",
      name: "Plain Tool",
      summary: "Regular plugin.",
      author: { login: "acme" },
      version: "1.0.0",
      surface: { hasSidebarUi: false, components: ["skills"] },
      categories: [],
      tags: [],
      requiresCredentials: false,
      stats: { stars: 5, pushedAt: "2026-12-20T00:00:00Z" },
      security: { riskTier: "low", capabilities: ["prompt_rules_only"] },
    });
    assert.doesNotMatch(nonOfficialCard, /mp-card-official/);
    assert.doesNotMatch(nonOfficialCard, /Official @EverythingAntigravity plugin/);

    const htmlPath = path.resolve(import.meta.dirname, "../ui/marketplace.html");
    const html = await fs.readFile(htmlPath, "utf8");
    assert.match(html, /https:\/\/www\.youtube\.com\/@EverythingAntigravity/);
    assert.match(html, /A product of <strong>Everything Antigravity<\/strong>/);
    assert.match(html, /id="channel-callout"/);
    assert.match(html, /everything-antigravity-logo\.png/);
  });
});
