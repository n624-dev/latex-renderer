#!/usr/bin/env node
import { readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import { isAddressInUse } from "./preview-port-conflict.mjs";
import { stopPreview } from "./stop-preview.mjs";

const host = "127.0.0.1";
const maxAttempts = 5;

for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
  if (await checkPreview(attempt < maxAttempts)) break;
}

async function checkPreview(allowRetry) {
  const port = await availablePort();
  const baseUrl = `http://${host}:${port}`;
  let output = "";
  let listening = false;

  const worker = spawn(
    "wrangler",
    ["dev", "--local", "--ip", host, "--port", String(port)],
    {
      cwd: new URL(".", import.meta.url),
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  // Wait for Wrangler to claim the port before probing it over HTTP.
  // Wrangler reports readiness over IPC. Accept the JSON string it sends today
  // and an already structured object.
  worker.on("message", (message) => {
    let ready = message;
    if (typeof message === "string") {
      try {
        ready = JSON.parse(message);
      } catch {
        return;
      }
    }
    if (ready === null || typeof ready !== "object") return;
    if (ready.event === "DEV_SERVER_READY" && ready.port === port) {
      listening = true;
    }
  });
  for (const stream of [worker.stdout, worker.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      output = `${output}${chunk}`.slice(-12_000);
    });
  }
  const exited = new Promise((resolve) => worker.once("exit", resolve));
  const closed = new Promise((resolve) => worker.once("close", resolve));

  try {
    if (!(await waitUntilReady())) {
      await closed; // The final diagnostic can arrive after the exit event.
      if (allowRetry && isAddressInUse(output)) return false;
      throw new Error(`Wrangler preview exited early:\n${output}`);
    }
    await assertPreview(baseUrl);
    return true;
  } finally {
    await stopPreview(worker, exited);
  }

  async function waitUntilReady() {
    for (let attempt = 0; ; attempt += 1) {
      if (worker.exitCode !== null || worker.signalCode !== null) return false;
      if (attempt === 80) {
        throw new Error(`Wrangler preview did not become ready:\n${output}`);
      }
      if (listening) {
        try {
          const response = await globalThis.fetch(`${baseUrl}/`, {
            redirect: "manual",
          });
          if (response.status === 200) return true;
        } catch {
          // Wrangler is still starting.
        }
      }
      await delay(250);
    }
  }
}

async function assertPreview(baseUrl) {
  await assertAsset("/", 200, "text/html", "Convert LaTeX to PDF");
  await assertAsset("/ja/", 200, "text/html", "LaTeXをPDFに変換");
  await assertAsset("/docs/", 200, "text/html", "最短でPDFを作る");
  await assertAsset(
    "/ja/downloads/",
    200,
    "text/html",
    '<h2 id="install">コマンドライン版をインストール</h2>',
  );
  await assertAsset("/docs/cli/", 200, "text/html", "レンダリング");
  await assertAsset("/fr/docs/cli/", 200, "text/html", '<html lang="fr">');
  await assertAsset(
    "/zh-CN/assets/docs-search.json",
    200,
    "application/json",
    '"/zh-CN/docs/cli/"',
  );
  await assertAsset("/docs/self-hosting/", 200, "text/html", "初回導入の順序");
  for (const [slug, heading] of [
    ["ai-connections", "接続を管理する"],
    ["outputs", "ページ画像を取得する"],
    ["server-setup", "ブラウザで開く"],
    ["lan-https", "LAN 向けに設定する"],
    ["lan-https-authority", "DNS を委任する"],
    ["updates", "正式版を適用する"],
    ["backups", "データを復旧する場合"],
  ]) {
    await assertAsset(`/docs/${slug}/`, 200, "text/html", heading);
  }
  await assertAsset("/assets/login.js", 200, "text/javascript", "/auth/config");
  await assertAsset("/assets/styles.css", 200, "text/css");
  await assertAsset(
    "/assets/docs-search.json",
    200,
    "application/json",
    '"title":"LaTeX Renderer の使い方"',
  );
  await assertAsset("/openapi/gateway.openapi.yaml", 200, "application/yaml");
  await assertAsset("/definitely-not-present", 404, "text/html");

  const icon = await globalThis.fetch(baseUrl + "/favicon.svg");
  const etag = icon.headers.get("etag");
  if (!etag || icon.status !== 200)
    throw new Error("Missing favicon validator");
  const conditional = await globalThis.fetch(baseUrl + "/favicon.svg", {
    headers: { "If-None-Match": etag },
  });
  if (conditional.status !== 304 || (await conditional.text()) !== "")
    throw new Error("Expected conditional favicon response");
  const immutable = "public, max-age=31536000, immutable";
  const fonts = readdirSync(
    new URL("./dist/assets/fonts/", import.meta.url),
  ).filter((name) => /\.[0-9a-f]{16}\.(?:woff2|css)$/.test(name));
  const home = await (await globalThis.fetch(baseUrl + "/")).text();
  const assets = new Set(
    Array.from(
      home.matchAll(/(?:src|href)="(\/assets\/[0-9a-f]{24}\/[^"]+)"/g),
      (match) => match[1],
    ),
  );
  const iconPath = [...assets].find((path) => path.endsWith("/favicon.svg"));
  if (assets.size < 3 || !fonts.length || !iconPath)
    throw new Error("Missing versioned assets");
  if (
    (await icon.text()) !==
    (await (await globalThis.fetch(baseUrl + iconPath)).text())
  )
    throw new Error("Versioned favicon differs from the original");
  for (const method of ["GET", "HEAD"]) {
    for (const [path, status, policy] of [
      ...fonts.map((name) => ["/assets/fonts/" + name, 200, immutable]),
      ...Array.from(assets, (path) => [path, 200, immutable]),
      ["/assets/fonts/Inter-OFL.txt", 200, "no-store, no-transform"],
      ["/assets/fonts/inter.css", 404, "no-store, no-transform"],
      [
        "/assets/fonts/missing.0123456789abcdef.woff2",
        404,
        "no-store, no-transform",
      ],
      [
        "/assets/fonts/missing.0123456789abcdef.css",
        404,
        "no-store, no-transform",
      ],
      [
        "/assets/000000000000000000000000/favicon.svg",
        404,
        "no-store, no-transform",
      ],
      ["/favicon.svg", 200, "public, max-age=300, must-revalidate"],
      ["/docs/", 200, "no-store, no-transform"],
      ["/assets/styles.css", 200, "public, max-age=60, must-revalidate"],
      [
        "/assets/site.js?v=previous",
        200,
        "public, max-age=60, must-revalidate",
      ],
      [
        "/fr/assets/docs-search.json?v=previous",
        200,
        "public, max-age=60, must-revalidate",
      ],
      ["/assets/missing.js", 404, "no-store, no-transform"],
      ["/fr/assets/missing.json", 404, "no-store, no-transform"],
      ["/client/install.ps1", 308, "public, max-age=0, must-revalidate"],
    ]) {
      const response = await globalThis.fetch(baseUrl + path, {
        method,
        redirect: "manual",
      });
      const cache = response.headers.get("cache-control");
      if (
        response.status !== status ||
        cache !== policy ||
        (method === "HEAD" && (await response.text()) !== "")
      ) {
        throw new Error([method, path, response.status, cache].join(" "));
      }
      await response.body?.cancel();
    }
  }

  const redirect = await globalThis.fetch(`${baseUrl}/client/install.ps1`, {
    redirect: "manual",
  });
  if (
    redirect.status !== 308 ||
    redirect.headers.get("location") !== "/downloads/windows/install.ps1"
  ) {
    throw new Error(`Preview redirect contract failed (${redirect.status})`);
  }
  assertWorkerMarker(redirect, "/client/install.ps1");
  globalThis.console.log(
    `Local Workers Static Assets preview passed at ${baseUrl}.`,
  );

  async function assertAsset(path, status, contentType, expectedText) {
    const response = await globalThis.fetch(`${baseUrl}${path}`, {
      redirect: "manual",
    });
    if (response.status !== status) {
      throw new Error(
        `Preview ${path} returned ${response.status}, expected ${status}`,
      );
    }
    assertWorkerMarker(response, path);
    if (!response.headers.get("content-type")?.startsWith(contentType)) {
      throw new Error(`Preview ${path} has an unexpected Content-Type`);
    }
    if (
      expectedText !== undefined &&
      !(await response.text()).includes(expectedText)
    ) {
      throw new Error(`Preview ${path} is missing expected content`);
    }
  }
}

async function availablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) {
    server.close();
    throw new Error("Could not allocate a local preview port");
  }
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

function assertWorkerMarker(response, path) {
  if (response.headers.get("x-latex-renderer-serving") !== "workers-static") {
    throw new Error(`Preview Worker marker missing for ${path}`);
  }
}
