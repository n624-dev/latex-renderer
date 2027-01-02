import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createWebApp } from "../apps/admin-web/src/app.js";
import { publicWebFontFiles } from "../apps/admin-web/src/assets/font-assets.js";
import { expectNoOpenFiles } from "./helpers/open-files.js";

const bytes = new TextEncoder().encode("test"),
  dist = {
    version: "0.2.0",
    archiveName: "latex-renderer-client-0.2.0.zip",
    manifest: bytes,
    installer: bytes,
    uninstaller: bytes,
    commonInstaller: bytes,
    commonUninstaller: bytes,
    archive: bytes,
    gatewayOpenApi: bytes,
    rendererOpenApi: bytes,
    adminOpenApi: bytes,
  };
const fontRoot = fileURLToPath(
  new URL("../apps/admin-web/font-assets/", import.meta.url),
);

// Files larger than one stream read, so delivery spans several chunks.
const largestFonts = publicWebFontFiles
  .filter(({ path }) => path.endsWith(".woff2"))
  .map((file) => ({ ...file, size: statSync(file.source).size }))
  .filter(({ size }) => size > 256 * 1024)
  .sort((a, b) => b.size - a.size)
  .slice(0, 2);

describe("bundled web font delivery", () => {
  it("only caches successful requests for registered hash names for a year", async () => {
    const app = createWebApp(dist);
    const stylesheet = publicWebFontFiles.find((file) =>
      file.path.endsWith(".css"),
    );
    if (!stylesheet) throw new Error("Missing font stylesheet");
    const rejected = await app.request("/" + stylesheet.path, {
      method: "POST",
    });
    expect(rejected.status).toBeGreaterThanOrEqual(400);
    expect(rejected.headers.get("cache-control")).toContain("no-store");
    for (const method of ["GET", "HEAD"]) {
      for (const { path } of publicWebFontFiles) {
        const response = await app.request("/" + path, { method });
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe(
          path.endsWith(".txt")
            ? "public, max-age=0, must-revalidate"
            : "public, max-age=31536000, immutable",
        );
        await response.arrayBuffer();
      }
      for (const name of [
        "inter.css",
        "inter.woff2",
        "removed.0123456789abcdef.css",
        "removed.0123456789abcdef.woff2",
        "manifest.json",
      ]) {
        const response = await app.request("/assets/fonts/" + name, { method });
        expect(response.status).toBe(404);
        expect(response.headers.get("cache-control")).toContain("no-store");
      }
    }
  });

  it("has bundled fonts larger than one stream read", () => {
    expect(largestFonts.length).toBeGreaterThan(0);
  });

  it.each(largestFonts)(
    "answers HEAD for $path with the GET headers and no open file",
    async ({ path }) => {
      const app = createWebApp(dist);
      const get = await app.request(`/${path}`);
      const getBody = new Uint8Array(await get.arrayBuffer());
      const head = await app.request(`/${path}`, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(get.status).toBe(200);
      expect(head.headers.get("Content-Type")).toBe(
        get.headers.get("Content-Type"),
      );
      expect(head.headers.get("Content-Length")).toBe(
        String(getBody.byteLength),
      );
      expect(head.body).toBeNull();
      await expectNoOpenFiles(fontRoot);
    },
  );
});
