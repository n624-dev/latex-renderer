import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";

class DifferentContent extends Error {}

const origin = new URL(process.argv[2]);
const client = await readManifest("manifest.json");
const mcpb = await readManifest("mcpb.json");
const docs = await readdir(new URL("./dist/docs/", import.meta.url), {
  withFileTypes: true,
});
const routes = [
  "/downloads/",
  "/docs/",
  ...docs
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => `/docs/${name}/`),
];

for (const route of routes) {
  const expected = await readFile(
    new URL(`./dist${route}index.html`, import.meta.url),
  );
  await verifyDownload(route, {
    size: expected.length,
    sha256: createHash("sha256").update(expected).digest("hex"),
  });
}

const clientGuide = await (await request("/docs/client/")).text();
if (
  !clientGuide.includes(
    'href="https://apt.n624.jp/latex-renderer/n624-latex.sources"',
  )
)
  throw new Error("The public client guide is missing the APT enrollment link");
const selfHosting = await (await request("/docs/self-hosting/")).text();
if (!selfHosting.includes("sudo /usr/bin/n624-latex server setup"))
  throw new Error("The public self-hosting guide is missing the setup command");

// The page itself is compared above, in whatever language it is built.
const downloads = await readFile(
  new URL("./dist/downloads/index.html", import.meta.url),
  "utf8",
);
for (const text of [client.version, client.archive]) {
  if (!downloads.includes(text))
    throw new Error(`Download page is missing ${text}`);
}
for (const [route, metadataRoute, expected] of [
  ["/downloads/client/latest.zip", "/downloads/client/manifest.json", client],
  ["/downloads/windows/latest.zip", "/downloads/windows/manifest.json", client],
  ["/downloads/mcpb/latest.mcpb", "/downloads/mcpb/mcpb.json", mcpb],
]) {
  const metadata = await (await request(metadataRoute)).json();
  for (const field of ["version", "archive", "size", "sha256"]) {
    if (metadata[field] !== expected[field])
      throw new Error(`${metadataRoute} has an unexpected ${field}`);
  }
  await verifyDownload(route, expected);
  await verifyDownload(
    new URL(expected.archive, new URL(route, origin)).pathname,
    expected,
  );
}
for (const name of [
  "install.mjs",
  "uninstall.mjs",
  "install.ps1",
  "uninstall.ps1",
]) {
  const bytes = await readFile(
    new URL(`../../client-dist/${name}`, import.meta.url),
  );
  await verifyDownload(
    `/downloads/${name.endsWith(".ps1") ? "windows" : "client"}/${name}`,
    {
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
  );
}

globalThis.console.log(
  `Verified ${routes.length} public pages and the exact v${client.version} client assets.`,
);

// Locations switch to a new Worker version one after another, so a page can
// still come from the previous version for a short time after a deployment.
async function verifyDownload(route, expected) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await compareDownload(route, expected);
    } catch (error) {
      if (!(error instanceof DifferentContent) || attempt === 20) throw error;
      await delay(3_000);
    }
  }
}

async function compareDownload(route, expected) {
  const response = await request(route);
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > expected.size)
      throw new DifferentContent(`${route} is larger than the verified asset`);
    hash.update(chunk);
  }
  if (size !== expected.size || hash.digest("hex") !== expected.sha256)
    throw new DifferentContent(
      `${route} differs from the verified Stable asset`,
    );
}

async function readManifest(name) {
  return JSON.parse(
    await readFile(
      new URL(`../../client-dist/${name}`, import.meta.url),
      "utf8",
    ),
  );
}

async function request(route) {
  const url = new URL(route, origin);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await globalThis.fetch(url, {
      redirect: "error",
      signal: globalThis.AbortSignal.timeout(15_000),
    });
    if (
      response.ok &&
      response.headers.get("x-latex-renderer-serving") === "workers-static"
    )
      return response;
    await response.body?.cancel();
    if (attempt === 5)
      throw new Error(
        `${route} did not reach the static Worker (HTTP ${response.status})`,
      );
    await delay(2_000);
  }
}
