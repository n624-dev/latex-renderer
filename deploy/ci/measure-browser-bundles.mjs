import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { arch, cpus, platform, release } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { parseArgs } from "node:util";
import vm from "node:vm";
import { gzipSync } from "node:zlib";
import { chromium, webkit } from "playwright";
import ts from "typescript";

const root = fileURLToPath(new URL("../../", import.meta.url));
// Last main commit before each migration (PRs #415, #507 and #510).
const baselines = {
  web: "161cc5405fdd4f4b01e1fb25eef5043efac633e9",
  clientSetup: "9757bb14f1c4740a0d130337d4d2f53cab67de79",
  serverSetup: "4e8b5a3faa5e1a2e5589ac2804c19a5097efa938",
};
const webAssets = [
  [
    "admin",
    "/admin/assets/admin.js?page=dashboard",
    "admin-script",
    "adminScript",
    true,
  ],
  [
    "admin-render",
    "/admin/assets/render.js",
    "render-script",
    "renderScript",
    true,
  ],
  [
    "app",
    "/app/assets/app.js?locale=ja&page=render",
    "app-script",
    "appScript",
    true,
  ],
  ["login", "/assets/login.js", "login-script", "loginScript", true],
  ["site", "/assets/site.js", "site-script", "siteScript", false],
];

function git(...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

function historicalFile(revision, path) {
  return git("show", `${revision}:${path}`);
}

async function readHistoricalWeb(directory) {
  const revision = baselines.web;
  const sourceRoot = "apps/admin-web/src";
  const { compilerOptions: historicalOptions } = JSON.parse(
    historicalFile(revision, "tsconfig.base.json"),
  );
  const { options } = ts.convertCompilerOptionsFromJson(
    historicalOptions,
    root,
  );
  // Keep the historical tsc output of the server-side generators. Bundling or
  // minifying them first would change the browser JS produced by toString().
  async function save(relativePath, text) {
    const path = join(directory, relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  async function emit(sourcePath, outputPath) {
    const source = historicalFile(revision, sourcePath);
    const { outputText } = ts.transpileModule(source, {
      fileName: sourcePath.replace(/\.ts$/, ".mts"),
      compilerOptions: { ...options, sourceMap: false },
    });
    await save(outputPath, outputText);
  }

  await save("package.json", JSON.stringify({ type: "module" }));
  const shared = "node_modules/@latex-renderer/shared";
  await save(
    `${shared}/package.json`,
    JSON.stringify({
      type: "module",
      exports: { "./locale": "./locale.js" },
    }),
  );
  await emit("packages/shared/src/locale.ts", `${shared}/locale.js`);
  for (const path of [
    "admin-english",
    "admin-messages",
    "app-english",
    "app-messages",
    "browser-locale",
    "catalog",
    "assets/auth-configuration",
    ...webAssets.map(([, , source]) => `assets/${source}`),
    ...Array.from(
      { length: 7 },
      (_, index) => `assets/admin-script-parts/part-${index + 1}`,
    ),
  ]) {
    await emit(`${sourceRoot}/${path}.ts`, `dist/${path}.js`);
  }
  for (const catalog of ["admin", "app"]) {
    const path = `locales/${catalog}/ja.json`;
    await save(path, historicalFile(revision, `apps/admin-web/${path}`));
  }
  return Promise.all(
    webAssets.map(async ([, , source, exported]) => {
      const module = await import(
        pathToFileURL(join(directory, `dist/assets/${source}.js`)).href
      );
      return module[exported];
    }),
  );
}

function script(text, path, module) {
  assert(typeof text === "string" && text.length > 0, `Missing script ${path}`);
  const bytes = Buffer.from(text);
  return {
    text,
    path,
    module,
    bytes,
    size: bytes.length,
    gzip: gzipSync(bytes).length,
  };
}

async function collectAssets(directory) {
  const { createWebApp } = await import("../../apps/admin-web/dist/app.js");
  const app = createWebApp({ archive: Buffer.alloc(0) });
  const historical = await readHistoricalWeb(directory);
  const assets = await Promise.all(
    webAssets.map(async ([name, path, , , module], index) => {
      const response = await app.request(path);
      assert.equal(response.status, 200, path);
      assert.match(
        response.headers.get("content-type") ?? "",
        /^text\/javascript\b/,
      );
      return {
        name,
        before: script(historical[index], path, module),
        after: script(await response.text(), path, module),
      };
    }),
  );
  for (const [name, path, revision, sourcePath, builtName] of [
    [
      "client-setup",
      "/assets/setup.js",
      baselines.clientSetup,
      "packages/setup-web/src/setup-browser.js",
      "setup.js",
    ],
    [
      "server-setup",
      "/script.js",
      baselines.serverSetup,
      "deploy/scripts/server-setup-browser.js",
      "server-setup.js",
    ],
  ]) {
    const built = await readFile(
      join(root, "packages/setup-web/dist/browser-assets", builtName),
      "utf8",
    );
    assets.push({
      name,
      before: script(historicalFile(revision, sourcePath), path, false),
      after: script(built, path, false),
    });
  }
  return assets;
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (fraction) =>
    Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(3));
  return { median: percentile(0.5), p95: percentile(0.95) };
}

async function samplePair(count, measure) {
  const times = { before: [], after: [] };
  for (let index = -5; index < count; index++) {
    const order = index % 2 === 0 ? ["before", "after"] : ["after", "before"];
    for (const version of order) {
      const value = await measure(version, index);
      if (index >= 0) times[version].push(value);
    }
  }
  return { before: stats(times.before), after: stats(times.after) };
}

function compile(asset, index) {
  // Vary the source to avoid reusing the compilation cache. Preserve the
  // script/module grammar used by the actual page, including top-level await.
  const source = `${asset.text}\n// sample ${index}`;
  const start = performance.now();
  if (asset.module) new vm.SourceTextModule(source);
  else new vm.Script(source);
  return performance.now() - start;
}

async function measureLoads(assets, results, count, engines) {
  const resources = new Map(
    assets.flatMap(({ name, before, after }) => [
      [`/${name}/before`, before.bytes],
      [`/${name}/after`, after.bytes],
    ]),
  );
  const server = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.url === "/") {
      response.setHeader("Content-Type", "text/html");
      response.end("<!doctype html><title>Browser bundle benchmark</title>");
    } else {
      const body = resources.get(request.url);
      response.writeHead(body ? 200 : 404, {
        "Content-Type": "text/javascript",
      });
      response.end(body);
    }
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    const versions = {};
    for (const engine of engines) {
      const browser = await { chromium, webkit }[engine].launch();
      try {
        versions[engine] = browser.version();
        const page = await browser.newPage();
        await page.goto(origin);
        for (const [index, asset] of assets.entries()) {
          results[index].loadMs[engine] = await samplePair(count, (version) =>
            page.evaluate(
              async ({ path, size }) => {
                const start = performance.now();
                const response = await globalThis.fetch(path, {
                  cache: "no-store",
                });
                const body = await response.arrayBuffer();
                const elapsed = performance.now() - start;
                if (!response.ok || body.byteLength !== size)
                  throw new Error(`Invalid benchmark response for ${path}`);
                return elapsed;
              },
              { path: `/${asset.name}/${version}`, size: asset[version].size },
            ),
          );
        }
      } finally {
        await browser.close();
      }
    }
    return versions;
  } finally {
    await server[Symbol.asyncDispose]();
  }
}

const { values } = parseArgs({
  options: {
    samples: { type: "string", default: "51" },
    browser: { type: "string", default: "both" },
  },
});
const count = Number(values.samples);
assert(
  Number.isSafeInteger(count) && count >= 5,
  "--samples must be an integer >= 5",
);
assert(
  ["both", "chromium", "webkit"].includes(values.browser),
  "--browser must be both, chromium, or webkit",
);
assert(vm.SourceTextModule, "Run Node with --experimental-vm-modules");
const tempRoot = process.env.TMPDIR ?? join(root, ".tmp");
await mkdir(tempRoot, { recursive: true });
const directory = await mkdtemp(join(tempRoot, "browser-bundles-"));
try {
  // Keep browser profiles and caches under the same scratch directory.
  process.env.TMPDIR = directory;
  process.env.XDG_CACHE_HOME = join(directory, "cache");
  process.env.XDG_CONFIG_HOME = join(directory, "config");
  process.env.XDG_DATA_HOME = join(directory, "data");
  process.env.XDG_RUNTIME_DIR = join(directory, "runtime");
  process.env.GST_REGISTRY = join(directory, "gstreamer-registry.bin");
  await mkdir(process.env.XDG_RUNTIME_DIR, { mode: 0o700 });
  const assets = await collectAssets(directory);
  const results = [];
  for (const { name, before, after } of assets) {
    results.push({
      name,
      path: after.path,
      grammar: after.module ? "module" : "script",
      bytes: { before: before.size, after: after.size },
      gzipBytes: { before: before.gzip, after: after.gzip },
      compileMs: await samplePair(count, (version, index) =>
        compile(version === "before" ? before : after, index),
      ),
      loadMs: {},
    });
  }
  const engines =
    values.browser === "both" ? ["chromium", "webkit"] : [values.browser];
  const browsers = await measureLoads(assets, results, count, engines);
  console.log(
    JSON.stringify(
      {
        revisions: { baselines, candidate: git("rev-parse", "HEAD") },
        environment: {
          node: process.version,
          v8: process.versions.v8,
          typescript: ts.version,
          os: `${platform()} ${release()} ${arch()}`,
          cpu: cpus()[0]?.model,
          browsers,
        },
        locale: "ja",
        samples: count,
        warmups: 5,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
