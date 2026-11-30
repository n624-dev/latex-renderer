import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { arch, cpus, platform, release } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";

const root = fileURLToPath(new URL("../../", import.meta.url));
// Last main commits before the corresponding browser migrations.
const baselines = {
  web: "161cc5405fdd4f4b01e1fb25eef5043efac633e9",
  clientSetup: "9757bb14f1c4740a0d130337d4d2f53cab67de79",
  serverSetup: "4e8b5a3faa5e1a2e5589ac2804c19a5097efa938",
};
const fixtureJobId = `job_${"a".repeat(32)}`;
const pages = [
  {
    name: "Admin dashboard",
    area: "web",
    path: "/admin/",
    ready: ["#updated:not(:empty)"],
    error: "#error",
  },
  {
    name: "Admin render",
    area: "web",
    path: "/admin/render/",
    ready: ['#render-target option[value="fixture-key"]'],
    error: "#render-error",
  },
  {
    name: "App render",
    area: "web",
    path: "/app/",
    ready: [
      '#app-project-select option[value="fixture-project"]',
      `#app-recent-jobs tbody a[href="/app/jobs/${fixtureJobId}/"]`,
    ],
    error: "#app-error",
  },
  {
    name: "Client Setup",
    area: "clientSetup",
    ready: ["#status-summary"],
    readyText: "Fixture diagnostic",
  },
  {
    name: "Server Setup",
    area: "serverSetup",
    ready: ["#fields:not([disabled])"],
  },
];
const options = { locale: "ja-JP", viewport: { width: 1200, height: 800 } };
const warmups = 2;
const requiredResources = new Set([
  "document",
  "stylesheet",
  "script",
  "font",
  "fetch",
  "xhr",
]);

function run(cwd, executable, ...args) {
  execFileSync(executable, args, {
    cwd,
    stdio: ["ignore", "inherit", "inherit"],
  });
}

async function archive(scratch, area, paths, workspace) {
  const directory = join(scratch, area);
  await mkdir(directory);
  const archive = execFileSync("git", ["archive", baselines[area], ...paths], {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
  });
  execFileSync("tar", ["-x", "-C", directory], { input: archive });
  if (workspace) {
    await symlink(join(root, "node_modules"), join(directory, "node_modules"));
    await symlink(
      join(root, workspace, "node_modules"),
      join(directory, workspace, "node_modules"),
    );
    // Emit the pinned source using its original compiler options. Third-party
    // and workspace dependencies come from the current lockfile and build.
    const compiler = createRequire(import.meta.url).resolve(
      "typescript/lib/tsc.js",
    );
    run(
      join(directory, workspace),
      process.execPath,
      compiler,
      "--noCheck",
      "-p",
      "tsconfig.json",
    );
  }
  return directory;
}

function importFrom(directory, path) {
  return import(pathToFileURL(join(directory, path)).href);
}

async function prepareBaselines(scratch) {
  const web = await archive(
    scratch,
    "web",
    ["apps/admin-web", "docs/public", "tsconfig.base.json"],
    "apps/admin-web",
  );
  const clientSetup = await archive(
    scratch,
    "clientSetup",
    ["packages/setup-web", "tsconfig.base.json"],
    "packages/setup-web",
  );
  run(
    join(clientSetup, "packages/setup-web"),
    process.execPath,
    "copy-browser.mjs",
  );
  const serverSetup = await archive(scratch, "serverSetup", [
    "deploy/scripts",
    "packages/server-setup-core",
    "packages/shared/src/locale.ts",
  ]);
  return { web, clientSetup, serverSetup };
}

const api = new Map(
  Object.entries({
    "/auth/session": { csrfToken: "fixture-csrf" },
    "/admin/api/v1/me": {
      role: "owner",
      displayName: "Fixture Owner",
      displayLocale: "ja",
    },
    "/admin/api/v1/system/status": {
      maintenance: "normal",
      worker: "running",
      writeEnabled: true,
      jobs: [],
    },
    "/admin/api/v1/jobs": { items: [], total: 0 },
    "/admin/api/v1/users": { items: [], total: 0 },
    "/admin/api/v1/jobs/render-targets": {
      items: [
        {
          apiKeyId: "fixture-key",
          apiKeyName: "Fixture Key",
          serviceAccountId: "fixture-account",
          serviceAccountName: "Fixture Account",
          userId: "fixture-user",
          userLabel: "Fixture Owner",
        },
      ],
    },
    "/app/api/v1/me": { isAdmin: false, displayLocale: "ja" },
    "/app/api/v1/projects": {
      items: [{ id: "fixture-project", displayName: "Fixture Project" }],
      hasMore: false,
    },
    "/app/api/v1/jobs": {
      items: [
        {
          id: fixtureJobId,
          documentName: "Fixture Document",
          projectName: "Fixture Project",
          status: "succeeded",
          createdAt: "2026-11-26T00:00:00Z",
        },
      ],
      hasMore: false,
    },
    "/app/api/v1/environment": { engines: ["lualatex"] },
  }),
);

async function startWeb(directory, path) {
  const require = createRequire(
    pathToFileURL(join(root, "apps/admin-web/package.json")),
  );
  const { createAdaptorServer } = require("@hono/node-server");
  const { createWebApp } = await importFrom(
    directory,
    "apps/admin-web/dist/app.js",
  );
  const app = createWebApp({ archive: new Uint8Array() });
  // The pinned Web revision served render.js, but redirected the old render
  // page to App. Serve its existing template under the historical response's
  // headers. Generate the HTML during the GET in both revisions.
  const historicalRenderPage =
    directory !== root && path === "/admin/render/"
      ? (await importFrom(directory, "apps/admin-web/dist/templates-admin.js"))
          .adminRenderPage
      : undefined;
  const server = createAdaptorServer({
    async fetch(request) {
      const pathname = new URL(request.url).pathname;
      const fixture = api.get(pathname);
      if (request.method === "GET" && fixture)
        return globalThis.Response.json(fixture, {
          headers: { "Cache-Control": "no-store" },
        });
      const response = await app.fetch(request);
      if (
        historicalRenderPage === undefined ||
        request.method !== "GET" ||
        pathname !== path
      )
        return response;
      const headers = new globalThis.Headers(response.headers);
      headers.delete("location");
      headers.set("Content-Type", "text/html; charset=utf-8");
      return new globalThis.Response(historicalRenderPage("ja"), { headers });
    },
    overrideGlobalObjects: false,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}${path}?locale=ja`,
    close: () => server[Symbol.asyncDispose](),
  };
}

function unexpectedAction() {
  throw new Error("Unexpected mutation in page benchmark");
}

async function startClientSetup(directory) {
  const { createSetupWebServer } = await importFrom(
    directory,
    "packages/setup-web/dist/index.js",
  );
  const web = await createSetupWebServer({
    actions: {
      status: () => ({
        status: "healthy",
        state: { skillTarget: "codex", mcpTarget: "none" },
      }),
      doctor: () => ({
        status: "degraded",
        checks: [
          { id: "credential", status: "warn", message: "Fixture diagnostic" },
        ],
      }),
      sampleRender: unexpectedAction,
      saveApiKey: unexpectedAction,
      removeApiKey: unexpectedAction,
      update: unexpectedAction,
      repair: unexpectedAction,
    },
  });
  return { url: web.bootstrapUrl, close: web.close };
}

async function startServerSetup(directory) {
  const { startServerSetupWeb } = await importFrom(
    directory,
    "deploy/scripts/server-setup-web.mjs",
  );
  const { importServerSetupReview } = await importFrom(
    directory,
    "packages/server-setup-core/src/index.mjs",
  );
  const model = importServerSetupReview(
    [
      "DEPLOYMENT_MODE=standalone",
      "AUTH_MODE=password",
      "PUBLIC_ORIGIN=https://renderer.example.test",
      "RENDERER_PUBLIC_URL=https://renderer.example.test",
      "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
      "STORAGE_ROOT=/var/lib/latex-renderer/storage",
      `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
      "",
    ].join("\n"),
  );
  const web = await startServerSetupWeb({
    current: () => model,
    preview: unexpectedAction,
    apply: unexpectedAction,
  });
  return {
    url: web.bootstrapUrl,
    close: () => {
      web.close();
      return web.closed;
    },
  };
}

async function samplePss(pid) {
  const pending = [pid];
  const seen = new Set();
  let total = 0;
  while (pending.length) {
    const processId = pending.pop();
    if (seen.has(processId)) continue;
    seen.add(processId);
    const directory = `/proc/${processId}`;
    try {
      // Children can be spawned by any thread, including a browser I/O thread.
      for (const thread of await readdir(`${directory}/task`)) {
        try {
          const children = await readFile(
            `${directory}/task/${thread}/children`,
            "utf8",
          );
          pending.push(
            ...children.trim().split(/\s+/).filter(Boolean).map(Number),
          );
        } catch (error) {
          if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
        }
      }
      const memory = await readFile(`${directory}/smaps_rollup`, "utf8");
      const pss = /^Pss:\s+(\d+) kB$/m.exec(memory);
      assert(pss, `Missing PSS for PID ${processId}`);
      total += Number(pss[1]);
    } catch (error) {
      if (
        processId === pid ||
        (error.code !== "ENOENT" && error.code !== "ESRCH")
      )
        throw error;
    }
  }
  assert(seen.size > 1 && total > 0, "Expected a live multiprocess browser");
  return total;
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (fraction) =>
    Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(2));
  return { median: percentile(0.5), p95: percentile(0.95) };
}

async function measure(engine, scene, directory) {
  const start = {
    web: startWeb,
    clientSetup: startClientSetup,
    serverSetup: startServerSetup,
  }[scene.area];
  const fixture = await start(directory, scene.path);
  try {
    const server = await engine.launchServer();
    try {
      const browser = await engine.connect(server.wsEndpoint());
      const page = await browser.newPage(options);
      const failures = [];
      const assertNoFailures = () =>
        assert.equal(failures.length, 0, failures.join("\n"));
      page.on("pageerror", (error) => failures.push(error.message));
      page.on("response", (response) => {
        if (response.status() >= 400)
          failures.push(
            `HTTP ${response.status()} ${new URL(response.url()).pathname}`,
          );
      });
      page.on("requestfailed", (request) => {
        const type = request.resourceType();
        if (requiredResources.has(type))
          failures.push(
            `Failed ${type} ${new URL(request.url()).pathname}: ${request.failure()?.errorText ?? "Unknown network error"}`,
          );
      });
      await page.addInitScript(
        ({ ready, readyText }) => {
          const win = globalThis;
          const observer = new win.MutationObserver(() => {
            const allReady = ready.every((selector) => {
              const target = win.document.querySelector(selector);
              return (
                target && (!readyText || target.textContent.includes(readyText))
              );
            });
            if (!allReady) return;
            observer.disconnect();
            win.controllerReadyMs = win.performance.now();
          });
          observer.observe(win.document, {
            subtree: true,
            childList: true,
            attributes: true,
            characterData: true,
          });
        },
        { ready: scene.ready, readyText: scene.readyText },
      );
      const response = await page.goto(fixture.url, {
        waitUntil: "load",
        timeout: 10_000,
      });
      assert.equal(response?.status(), 200);
      assertNoFailures();
      try {
        await page.waitForFunction(
          () => globalThis.controllerReadyMs > 0,
          undefined,
          { timeout: 5_000 },
        );
      } catch (cause) {
        throw new Error(
          `Controller did not initialize at ${new URL(page.url()).pathname}: ${failures.join(", ") || (await page.locator(scene.error ?? "main").allTextContents()).join(" ")}`,
          { cause },
        );
      }
      const timing = await page.evaluate(async () => {
        const win = globalThis;
        await win.document.fonts.ready;
        await new Promise((resolve) =>
          win.requestAnimationFrame(() => win.requestAnimationFrame(resolve)),
        );
        const entry = (name) =>
          win.performance.getEntriesByName(name, "paint")[0]?.startTime ?? null;
        return {
          firstPaintMs: entry("first-paint"),
          firstContentfulPaintMs: entry("first-contentful-paint"),
          controllerReadyMs: win.controllerReadyMs,
        };
      });
      assertNoFailures();
      assert(
        timing.firstContentfulPaintMs > 0,
        "Missing first-contentful-paint",
      );
      if (scene.error)
        assert.equal(
          (await page.locator(scene.error).textContent()).trim(),
          "",
        );
      // Let startup work settle, then take the median of three PSS snapshots.
      await setTimeout(1000);
      const memory = [];
      for (let index = 0; index < 3; index++) {
        memory.push(await samplePss(server.process().pid));
        if (index < 2) await setTimeout(100);
      }
      assertNoFailures();
      return {
        version: browser.version(),
        ...timing,
        idlePssMiB: stats(memory).median / 1024,
      };
    } finally {
      await server.close();
    }
  } finally {
    await fixture.close();
  }
}

const { values } = parseArgs({
  options: {
    samples: { type: "string", default: "15" },
    browser: { type: "string", default: "both" },
  },
});
const count = Number(values.samples);
assert(
  Number.isSafeInteger(count) && count >= 1,
  "--samples must be a positive integer",
);
assert(
  ["both", "chromium", "webkit"].includes(values.browser),
  "--browser must be both, chromium, or webkit",
);
assert.equal(platform(), "linux", "Browser process PSS requires Linux /proc");
await readFile("/proc/self/smaps_rollup");

const tempRoot = process.env.TMPDIR ?? join(root, ".tmp");
await mkdir(tempRoot, { recursive: true });
const scratch = await mkdtemp(join(tempRoot, "browser-pages-"));
try {
  for (const [key, path] of Object.entries({
    TMPDIR: "",
    TMP: "",
    TEMP: "",
    XDG_CACHE_HOME: "cache",
    XDG_CONFIG_HOME: "config",
    XDG_DATA_HOME: "data",
    XDG_RUNTIME_DIR: "runtime",
    GST_REGISTRY: "gstreamer-registry.bin",
  }))
    process.env[key] = join(scratch, path);
  await mkdir(process.env.XDG_RUNTIME_DIR, { mode: 0o700 });
  const historical = await prepareBaselines(scratch);
  const engines =
    values.browser === "both"
      ? [chromium, webkit]
      : [{ chromium, webkit }[values.browser]];
  const browsers = {};
  const results = [];
  for (const engine of engines) {
    for (const scene of pages) {
      console.error(`Measuring ${engine.name()} / ${scene.name}`);
      const samples = { before: [], after: [] };
      for (let index = -warmups; index < count; index++) {
        const order =
          index % 2 === 0 ? ["before", "after"] : ["after", "before"];
        for (const version of order) {
          const sample = await measure(
            engine,
            scene,
            version === "before" ? historical[scene.area] : root,
          ).catch((cause) => {
            throw new Error(
              `${engine.name()} / ${scene.name} / ${version} / sample ${index}`,
              { cause },
            );
          });
          const { version: browserVersion, ...metrics } = sample;
          browsers[engine.name()] = browserVersion;
          if (index >= 0) samples[version].push(metrics);
        }
      }
      const summarize = (series) =>
        Object.fromEntries(
          Object.keys(series[0]).map((metric) => {
            const values = series.map((sample) => sample[metric]);
            if (values.every((value) => value === null)) return [metric, null];
            assert(
              values.every((value) => Number.isFinite(value) && value > 0),
              `Incomplete ${metric} samples`,
            );
            return [metric, stats(values)];
          }),
        );
      results.push({
        browser: engine.name(),
        page: scene.name,
        before: summarize(samples.before),
        after: summarize(samples.after),
        pairs: samples.before.map((before, index) => ({
          before,
          after: samples.after[index],
        })),
      });
    }
  }
  console.log(
    JSON.stringify(
      {
        revisions: {
          baselines,
          candidate: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: root,
            encoding: "utf8",
          }).trim(),
        },
        environment: {
          node: process.version,
          os: `${platform()} ${release()} ${arch()}`,
          cpu: cpus()[0]?.model,
          browsers,
        },
        ...options,
        samples: count,
        warmups,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await rm(scratch, { recursive: true, force: true });
}
