import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Browser, Locator } from "playwright";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import {
  ApiKeyService,
  BrowserAuthenticationService,
  CSRF_COOKIE,
  SESSION_COOKIE,
} from "@latex-renderer/auth";
import {
  artifactStoragePath,
  RendererDatabase,
  type ArtifactRow,
} from "@latex-renderer/database";
import {
  DEFAULT_RESOURCE_LIMITS,
  newId,
  sha256Hex,
} from "@latex-renderer/shared";
import { TicketService } from "@latex-renderer/ticket";
import { createAdminApp } from "../../apps/admin-api/src/app.js";
import { appCatalog } from "../../apps/admin-web/src/app-messages.js";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import {
  zipSingleTex,
  zipStoredFiles,
} from "../../apps/admin-web/src/browser/render/zip-writer.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import { createRendererApp } from "../../apps/renderer-api/src/app.js";
import { readZipBytes } from "../fixtures/zip-text-files.mjs";
import { ingressTlsFixture } from "../fixtures/server-ingress.js";
import {
  browserSettings,
  launchTestBrowser,
} from "../helpers/browser-engine.js";
import { cssPixels } from "../helpers/browser-layout.js";
import { readFixtureBody } from "../helpers/fixture-http.js";

const web = createWebApp({ archive: new Uint8Array() } as ClientDistribution);
const userId = "user_source";
const outsiderId = "user_outsider";
const oldDeadline = "2000-01-01T00:00:00.000Z";
const futureDeadline = "2099-01-01T00:00:00.000Z";
const tex = {
  path: "main.tex",
  bytes: Buffer.from("\\documentclass{article}\n"),
};
const zipLabel = "Download Source ZIP";
const unavailableMessage = "Could not download the source files.";
let browser: Browser | undefined;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});

async function fixture(
  seed?: (database: RendererDatabase, storageRoot: string) => Promise<void>,
) {
  const tls = ingressTlsFixture();
  const database = new RendererDatabase(":memory:");
  const server = createServer({ key: tls.key, cert: tls.certificate });
  const contentDispositions = new Map<string, string>();
  onTestFinished(async () => {
    try {
      server.closeAllConnections();
      if (server.listening) {
        server.close();
        await once(server, "close");
      }
    } finally {
      database.close();
      tls.cleanup();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No fixture address");
  const origin = `https://127.0.0.1:${address.port}`;
  const timestamp = new Date().toISOString();
  await seed?.(database, tls.root);
  database.migrate();
  const browserAuth = new BrowserAuthenticationService({
    database,
    mode: "password",
    publicOrigin: origin,
    passwordPepper: Buffer.alloc(32, 4),
    scryptLogN: 12,
  });
  const tickets = new TicketService(
    database,
    "latex-renderer",
    "latex-render",
    { kid: "v1", secret: Buffer.alloc(32, 7) },
    [],
  );
  const api = createAdminApp({
    database,
    apiKeys: new ApiKeyService(
      database,
      new Map([["v1", Buffer.alloc(32, 1)]]),
      "v1",
    ),
    browserAuth,
    deploymentMode: "standalone",
    publicOrigin: origin,
    allowedOrigins: new Set([origin]),
    writeEnabled: true,
    storageRoot: tls.root,
    rendererVersion: "test",
    maxOutputBytes: 1024 * 1024,
    maxQueueLength: 20,
    maxUserStorageBytes: 1024 * 1024,
    minFreeStorageBytes: 0,
    activeTicketKid: "v1",
    verificationTicketKids: [],
    renderTickets: { tickets, rendererPublicUrl: origin },
  });
  const renderer = createRendererApp({
    database,
    tickets,
    storageRoot: tls.root,
    ...DEFAULT_RESOURCE_LIMITS,
    minFreeStorageBytes: 0,
    artifactRetentionHours: 24,
  });
  server.on("request", (incoming, outgoing) => {
    const cancel = new AbortController();
    void (async () => {
      const url = new URL(incoming.url ?? "/", origin);
      const method = incoming.method ?? "GET";
      outgoing.once("close", () => {
        if (!outgoing.writableFinished) cancel.abort();
      });
      const forwarded = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined)
          forwarded.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      const request = new Request(url, {
        method,
        headers: forwarded,
        signal: cancel.signal,
        ...((method === "POST" || method === "PUT") && {
          body: new Uint8Array(await readFixtureBody(incoming)),
        }),
      });
      const app = /^\/(?:app\/api|auth)\//.test(url.pathname)
        ? api
        : url.pathname.startsWith("/api/")
          ? renderer
          : web;
      const response = await app.fetch(request);
      // Navigation can close the connection during Source verification.
      // A closed destination makes pipeline reject before it can handle
      // the error emitted by Readable.fromWeb for an aborted body.
      if (outgoing.destroyed) {
        await response.body?.cancel();
        return;
      }
      const headers = Object.fromEntries(response.headers);
      delete headers["set-cookie"];
      outgoing.writeHead(response.status, {
        ...headers,
        "Set-Cookie": response.headers.getSetCookie(),
      });
      if (method === "GET" && headers["content-disposition"] !== undefined)
        contentDispositions.set(url.href, headers["content-disposition"]);
      if (response.body)
        await pipeline(
          Readable.fromWeb(
            response.body as Parameters<typeof Readable.fromWeb>[0],
          ),
          outgoing,
        );
      else outgoing.end();
    })().catch((error: unknown) =>
      // The browser closed this connection, so nobody receives the error.
      outgoing.destroy(
        error instanceof Error && !cancel.signal.aborted ? error : undefined,
      ),
    );
  });

  async function openPage(id: string, locale = "en", timezoneId = "UTC") {
    if (!browser) throw new Error("Browser not started");
    const testBrowser = browser;
    if (!database.users.get(id))
      database.users.insertInvitation({
        id,
        displayName: id,
        role: id === userId ? "user" : "admin",
        createdBy: "test",
        timestamp,
      });
    const password = "browser test source downloads";
    await browserAuth.createPasswordCredential({
      userId: id,
      loginName: id,
      password,
    });
    const session = await browserAuth.loginPassword({
      loginName: id,
      password,
      ipAddress: "127.0.0.1",
      request: new Request(origin, {
        method: "POST",
        headers: { Origin: origin },
      }),
    });
    const context = await testBrowser.newContext({
      hasTouch: browserSettings().hasTouch,
      locale,
      timezoneId,
      ignoreHTTPSErrors: true,
    });
    onTestFinished(() => context.close());
    await context.addCookies([
      {
        name: SESSION_COOKIE,
        value: session.token,
        url: origin,
        secure: true,
        httpOnly: true,
        sameSite: "Lax",
      },
      {
        name: CSRF_COOKIE,
        value: session.csrfToken,
        url: origin,
        secure: true,
        sameSite: "Strict",
      },
    ]);
    // A slow runner can need longer to open a page than to update it.
    context.setDefaultNavigationTimeout(15_000);
    context.setDefaultTimeout(5000);
    return context.newPage();
  }

  async function source(files: readonly (typeof tex)[]) {
    const id = newId("source");
    const zip = zipStoredFiles(
      files.map(({ path, bytes }) => ({ name: path, bytes })),
    );
    const storageKey = `sources/${id}/source.zip`;
    const archivePath = join(tls.root, storageKey);
    await mkdir(dirname(archivePath), { recursive: true });
    await writeFile(archivePath, zip);
    const sha256 = sha256Hex(zip);
    database.sources.insertReserved({
      id,
      ownerUserId: userId,
      size: zip.length,
      sha256,
      storageKey,
      timestamp,
      expiresAt: futureDeadline,
      oneOffDownload: true,
    });
    database.sources.transition(id, ["reserved"], "ready", timestamp, {
      uploaded_at: timestamp,
      paths_json: JSON.stringify(files.map(({ path }) => path)),
    });
    return {
      id,
      zip: Buffer.from(zip),
      archivePath,
      apiPath: `/app/api/v1/sources/${id}`,
      path: `/app/sources/${id}/`,
    };
  }

  function failedJob(input: Awaited<ReturnType<typeof source>>) {
    const id = newId("job");
    const principal = database.transaction(() =>
      database.webPrincipals.ensure(userId),
    );
    expect(
      database.jobs.insertQueued({
        id,
        userId,
        serviceAccountId: principal.service_account_id,
        apiKeyId: principal.api_key_id,
        rendererVersion: "test",
        sourceId: input.id,
        entrypoint: tex.path,
        timestamp,
        reservedOutputBytes: 0,
      }),
    ).toBe(1);
    database.transitionJob(id, ["queued"], "failed", {
      completed_at: timestamp,
    });
    return `/app/jobs/${id}/`;
  }

  async function output(
    jobPath: string,
    bytes: Buffer,
    type = "log",
    pathName = "compile.log",
  ) {
    const jobId = jobPath.split("/")[3] ?? "";
    const artifact: ArtifactRow = {
      id: newId("artifact"),
      job_id: jobId,
      type,
      relative_path: pathName,
      storage_generation: 1,
      size: bytes.length,
      sha256: sha256Hex(bytes),
      created_at: timestamp,
    };
    const path = artifactStoragePath(tls.root, artifact);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    database.artifacts.insert(artifact);
  }

  return {
    database,
    origin,
    openPage,
    source,
    failedJob,
    output,
    contentDispositions,
  };
}

function saveRevision(database: RendererDatabase, sourceId: string) {
  const projectId = newId("project");
  const revisionId = newId("revision");
  const timestamp = new Date().toISOString();
  database.projects.insert({
    id: projectId,
    ownerUserId: userId,
    displayName: "Saved",
    timestamp,
  });
  database.projects.insertRevision({
    id: revisionId,
    projectId,
    sourceId,
    displayName: "First",
    originalFilename: "source.zip",
    entrypoint: tex.path,
    timestamp,
  });
  return { projectId, revisionId, timestamp };
}

async function downloaded(link: Locator, filename: string, bytes: Buffer) {
  const [download] = await Promise.all([
    link.page().waitForEvent("download"),
    link.click(),
  ]);
  // The engines sanitize suggested names after decoding Content-Disposition.
  // Check the original header and file bytes separately.
  const { engine } = browserSettings();
  const expectedFilename =
    engine === "webkit" && process.platform === "linux"
      ? filename.replaceAll(" ", "_")
      : engine === "firefox"
        ? filename.replaceAll("%", "_")
        : filename;
  expect(download.suggestedFilename().normalize()).toBe(
    expectedFilename.normalize(),
  );
  expect(await readFile(await download.path())).toEqual(bytes);
  await download.delete();
  return download.url();
}

it("downloads the original ZIP and nested files from a failed one-off result and Source detail", async () => {
  const { database, origin, openPage, source, failedJob, contentDispositions } =
    await fixture();
  const page = await openPage(userId);
  const chapter = {
    path: "章/日本語 e\u0301+#%.tex",
    bytes: Buffer.from([0x82, 0xa0, 0x0d, 0x0a]),
    disposition: `attachment; filename="____e____.tex"; filename*=UTF-8''%E6%97%A5%E6%9C%AC%E8%AA%9E%20e%CC%81%2B%23%25.tex`,
  };
  const image = {
    path: "章/figure.png",
    bytes: Buffer.from([0x89, 0x50, 0x00, 0xff]),
    disposition: `attachment; filename="figure.png"; filename*=UTF-8''figure.png`,
  };
  const input = await source([tex, chapter, image]);
  database.settings.setUserRetention(userId, "source_retention_hours", 12);
  database.raw
    .prepare("UPDATE sources SET expires_at=? WHERE id=?")
    .run(new Date(Date.now() + 3600000).toISOString(), input.id);
  const jobPath = failedJob(input);
  database.raw
    .prepare("UPDATE sources SET expires_at=? WHERE id=?")
    .run(oldDeadline, input.id);
  const initial = database.sources.get(input.id);
  const retainedUntil = initial?.render_retained_until;
  if (!retainedUntil) throw new Error("Missing one-off Job Source deadline");
  await page.goto(origin + jobPath);
  await page
    .locator("#app-job-detail")
    .getByText("Failed", { exact: true })
    .waitFor();
  const zip = page.getByRole("link", { name: zipLabel });
  await page
    .getByText(/^Source files available until .+\. \(User setting\)$/)
    .waitFor();
  expect(Date.parse(retainedUntil)).toBeGreaterThan(Date.now());
  const details = await page.request.get(origin + input.apiPath);
  expect(details.status()).toBe(200);
  await expect(details.json()).resolves.toMatchObject({
    expiresAt: retainedUntil,
    retention: { deadline: retainedUntil, origin: "user", reasons: ["user"] },
  });
  const zipName = `${input.id}.zip`;
  const zipUrl = await downloaded(zip, zipName, input.zip);
  expect(contentDispositions.get(zipUrl)).toBe(
    `attachment; filename="${zipName}"; filename*=UTF-8''${zipName}`,
  );
  const texUrl = await downloaded(
    page.getByRole("link", { name: "Download main.tex" }),
    "main.tex",
    tex.bytes,
  );
  expect(contentDispositions.get(texUrl)).toBe(
    `attachment; filename="main.tex"; filename*=UTF-8''main.tex`,
  );
  const previousSize = page.viewportSize();
  const sourceDetails = page.getByRole("link", { name: "Source details" });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    const firstText = await sourceDetails.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().left;
    });
    const zipBox = await zip.boundingBox();
    const detailBox = await sourceDetails.boundingBox();
    if (!zipBox || !detailBox) throw new Error("Missing source links");
    expect(Math.abs(firstText - detailBox.x)).toBeLessThanOrEqual(1);
    if (detailBox.y >= zipBox.y + zipBox.height)
      expect(Math.abs(firstText - zipBox.x)).toBeLessThanOrEqual(1);
  }
  if (previousSize) await page.setViewportSize(previousSize);
  await sourceDetails.click();
  await page.waitForURL(origin + input.path);
  expect(
    await page.locator("#app-source-detail thead th").first().textContent(),
  ).toBe("Files");
  const head = await page.request.head(
    origin + input.apiPath + "/file?path=" + encodeURIComponent(chapter.path),
  );
  expect(head.status()).toBe(200);
  expect(head.headers()["content-disposition"]).toBe(chapter.disposition);
  for (const file of [chapter, image]) {
    const url = await downloaded(
      page.getByRole("link", { name: `Save: ${file.path}` }),
      file.path.slice(file.path.lastIndexOf("/") + 1),
      file.bytes,
    );
    expect(contentDispositions.get(url)).toBe(file.disposition);
  }
  expect(database.sources.get(input.id)).toEqual(initial);
  expect(
    database.raw.prepare("SELECT COUNT(*) AS count FROM projects").get(),
  ).toEqual({ count: 0 });
  expect(
    database.raw.prepare("SELECT COUNT(*) AS count FROM jobs").get(),
  ).toEqual({ count: 1 });
});

it.each(["ja", "en"] as const)(
  "keeps source history readable with short and long document names in %s",
  async (locale) => {
    const { database, origin, openPage, source, failedJob, output } =
      await fixture();
    const page = await openPage(userId, locale);
    const history = page.locator("#app-source-jobs");
    for (const name of ["slides.tex", "Integration".repeat(12) + ".tex"]) {
      const input = await source([tex, { ...tex, path: name }]);
      const saved = failedJob(input);
      database.raw
        .prepare(
          "UPDATE jobs SET status='succeeded',engine='lualatex' WHERE id=?",
        )
        .run(saved.split("/")[3] ?? "");
      await output(saved, Buffer.from("%PDF-1.7"), "pdf", "result.pdf");
      const failed = failedJob(input);
      database.raw
        .prepare("UPDATE jobs SET entrypoint=?,engine='xelatex' WHERE id=?")
        .run(name, failed.split("/")[3] ?? "");
      await page.goto(origin + input.path);
      const bundle = history.locator("[data-bundle]");
      const pdf = history.locator(".outputs a[download]");
      await bundle.waitFor();
      expect(
        await history.locator("td:nth-child(3)").allTextContents(),
      ).toEqual(expect.arrayContaining(["LuaLaTeX", "XeLaTeX"]));
      const link = history.locator(`.main a[href="${failed}"]`);
      expect(await link.textContent()).toBe(name);
      const labels = appCatalog(locale);
      expect(
        await history
          .locator(`tr:has(a[href="${failed}"]) td`)
          .nth(4)
          .innerText(),
      ).toContain(labels.unavailableDeadline);
      expect(await history.textContent()).not.toContain(
        labels.originalDeadline,
      );
      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height: 800 });
        const desktop = width === 1280;
        const layout = await history.evaluate((el, wide) => {
          const lines = (node: Node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return new Set(
              Array.from(range.getClientRects(), (rect) =>
                Math.round(rect.top),
              ),
            ).size;
          };
          const single = el.querySelectorAll(
            "td:nth-child(3), time, .state span, .outputs a[download]" +
              (wide ? ", th" : ""),
          );
          return {
            overflow:
              document.documentElement.scrollWidth > innerWidth ||
              Array.from(el.querySelectorAll("td, .main a, .btn")).some(
                (cell) =>
                  cell.scrollWidth > cell.clientWidth ||
                  cell.scrollHeight > cell.clientHeight,
              ),
            split: Array.from(single)
              .filter((cell) => lines(cell) !== 1)
              .map((cell) => cell.textContent),
            names: Array.from(el.querySelectorAll(".main a"), (a) => {
              const text = a.firstChild;
              const time = a.closest("tr")?.querySelector("time");
              if (!text || !time)
                throw new Error("Missing document name or date");
              return [
                text.textContent,
                lines(text) > 1,
                time.getBoundingClientRect().top >=
                  a.getBoundingClientRect().bottom,
              ];
            }),
            zipLines: Array.from(el.querySelectorAll("[data-bundle]"), lines),
          };
        }, desktop);
        expect(layout.overflow).toBe(false);
        expect(layout.split).toEqual([]);
        expect(layout.names).toEqual(
          expect.arrayContaining([
            [tex.path, false, false],
            [name, name !== "slides.tex", !desktop && name !== "slides.tex"],
          ]),
        );
        const alignment = await history.evaluate((el) => {
          const link = el.querySelector("[data-bundle]");
          const pdf = el.querySelector(".outputs a[download]");
          const heading = el.querySelector("th:last-child");
          if (!link || !pdf || !heading)
            throw new Error("Missing result controls");
          const left = (node: Element) =>
            node.getBoundingClientRect().left +
            parseFloat(getComputedStyle(node).paddingLeft);
          return {
            pdf: left(pdf),
            zip: left(link),
            heading: left(heading),
            height: link.getBoundingClientRect().height,
            gap:
              link.getBoundingClientRect().top -
              pdf.getBoundingClientRect().bottom,
          };
        });
        expect(alignment.zip).toBeCloseTo(alignment.pdf, 0);
        if (desktop) expect(alignment.pdf).toBeCloseTo(alignment.heading, 0);
        else expect(alignment.height).toBeGreaterThanOrEqual(44);
        expect(cssPixels(Math.abs(alignment.gap))).toBe(0);
        const spacing = await page
          .locator("#app-source-detail")
          .evaluate((node) => {
            const heading = document.querySelector(".font-check h2");
            if (!heading) throw new Error("Missing font heading");
            return (
              heading.getBoundingClientRect().top -
              node.getBoundingClientRect().bottom
            );
          });
        expect(spacing).toBeGreaterThanOrEqual(24);
        expect(layout.zipLines).toHaveLength(1);
        expect(layout.zipLines[0]).toBeLessThanOrEqual(2);
        await link.click({ trial: true });
        await pdf.click({ trial: true });
        await bundle.click({ trial: true });
      }
    }
  },
);

it("opens the selected conversion and its current outputs from a phone", async () => {
  const { database, origin, openPage, source, failedJob, output } =
    await fixture();
  const page = await openPage(userId);
  await page.setViewportSize({ width: 360, height: 740 });
  const input = await source([tex]);
  const path = failedJob(input);
  const id = path.split("/")[3] ?? "";
  database.raw
    .prepare("UPDATE jobs SET status='succeeded',engine='xelatex' WHERE id=?")
    .run(id);
  const pdf = Buffer.from("%PDF-1.7\n");
  const svg = Buffer.from("<svg/>");
  const svgPath = "svg/objects/math-000001.svg";
  await output(path, pdf, "pdf", "result.pdf");
  await output(path, svg, "svg", svgPath);
  const other = failedJob(input);
  await page.goto(origin + input.path);
  const history = page.locator("#app-source-jobs");
  const row = history
    .locator("tr")
    .filter({ has: page.locator(`a[href="${path}"]`) });
  await row.getByText("XeLaTeX").waitFor();
  await row
    .locator("td")
    .nth(4)
    .filter({ hasText: /^Available until / })
    .waitFor();
  expect(await row.locator("td").count()).toBe(6);
  expect(await row.locator(".outputs").innerText()).not.toContain(
    "Available until",
  );
  await page
    .locator("#app-source-detail")
    .getByText(/^Source files available until /)
    .waitFor();
  await downloaded(
    row.getByRole("link", { name: "Save PDF" }),
    "result.pdf",
    pdf,
  );
  await row.locator("summary").press("Enter");
  await downloaded(
    row.getByRole("link", { name: "math-000001.svg" }),
    "math-000001.svg",
    svg,
  );
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    row.locator("[data-bundle]").click(),
  ]);
  const files = await readZipBytes(await readFile(await download.path()));
  expect(files.get("source.zip")).toEqual(input.zip);
  expect(files.get("result.pdf")).toEqual(pdf);
  expect(files.get(svgPath)).toEqual(svg);
  await download.delete();
  expect(
    await history.locator(`tr:has(a[href="${other}"]) .outputs a`).count(),
  ).toBe(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await row.locator(".main a").press("Enter");
  await page.waitForURL(origin + path);

  database.sources.transition(
    input.id,
    ["ready"],
    "deleted",
    new Date().toISOString(),
  );
  await page.goto(origin + input.path);
  await page
    .getByText("The source files have been deleted or are being deleted.")
    .waitFor();
  await row.getByRole("link", { name: "Save PDF" }).waitFor();
  expect(await row.locator("[data-bundle]").isVisible()).toBe(false);
});

it("filters before paging, keeps expired history and never lists another owner's Jobs", async () => {
  const { database, origin, openPage, source, failedJob, output } =
    await fixture();
  const page = await openPage(userId);
  const input = await source([tex]);
  const paths = Array.from({ length: 11 }, () => failedJob(input))
    .sort()
    .reverse();
  const expired = paths[0] ?? "";
  await output(expired, Buffer.from("log"));
  database.raw
    .prepare("UPDATE jobs SET completed_at=? WHERE id=?")
    .run(oldDeadline, expired.split("/")[3] ?? "");
  database.raw
    .prepare("UPDATE jobs SET status='canceled' WHERE id=?")
    .run(paths[1]?.split("/")[3] ?? "");
  const removed = failedJob(input);
  database.raw
    .prepare("UPDATE jobs SET deleted_at=? WHERE id=?")
    .run(oldDeadline, removed.split("/")[3] ?? "");
  const unrelated = failedJob(await source([tex]));
  database.raw
    .prepare("UPDATE jobs SET created_at=? WHERE id=?")
    .run(futureDeadline, unrelated.split("/")[3] ?? "");
  const visitor = await openPage(outsiderId);
  const response = await visitor.request.get(
    origin + "/app/api/v1/jobs?sourceId=" + input.id,
  );
  expect(await response.json()).toMatchObject({
    items: [],
    nextCursor: null,
    hasMore: false,
  });
  await page.goto(origin + input.path);
  const history = page.locator("#app-source-jobs");
  const links = history.locator(".main a");
  const hrefs = () =>
    links.evaluateAll((items) =>
      items.map((item) => item.getAttribute("href")),
    );
  const more = history.getByRole("button", { name: "Next page" });
  await more.waitFor();
  expect(await hrefs()).toEqual(paths.slice(0, 10));
  expect(await history.locator("tbody tr").first().innerText()).toContain(
    "Expired",
  );
  expect(await history.locator("tbody tr").nth(1).innerText()).toContain(
    "Canceled",
  );
  expect(await history.locator(".outputs a").count()).toBe(0);
  await more.press("Enter");
  await links.nth(10).waitFor();
  expect(await hrefs()).toEqual(paths);
  expect(
    await links.last().evaluate((el) => document.activeElement === el),
  ).toBe(true);
  expect(await more.count()).toBe(0);
});

it("downloads a Source with its results and the Source ZIP of a saved revision", async () => {
  const { database, origin, openPage, source, failedJob, output } =
    await fixture();
  const page = await openPage(userId);
  const input = await source([tex]);
  const jobPath = failedJob(input);
  const logBytes = Buffer.from("! Undefined control sequence.\n");
  await output(jobPath, logBytes);
  await page.goto(origin + jobPath);
  await page.locator("#app-job-detail details.menu > summary").click();
  const both = page.getByRole("link", {
    name: "Download Source and results as ZIP",
  });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    both.click(),
  ]);
  const files = await readZipBytes(await readFile(await download.path()));
  expect(files.get("source.zip")).toEqual(input.zip);
  expect(files.get("compile.log")).toEqual(logBytes);
  await download.delete();

  await page.goto(origin + input.path);
  await page.locator("#app-source-jobs [data-bundle]").waitFor();
  expect(await page.locator("#app-source-jobs .outputs a").count()).toBe(1);
  await page.goto(origin + jobPath);

  // Every finished Job with outputs offers them; one without outputs does not.
  const id = /job_[a-f0-9]{32}/.exec(jobPath)?.[0] ?? "";
  database.raw.prepare("UPDATE jobs SET status='timeout' WHERE id=?").run(id);
  await page.reload();
  await page.locator("#app-job-detail details.menu > summary").click();
  await both.waitFor();
  expect(
    (
      await page.request.head(origin + String(await both.getAttribute("href")))
    ).status(),
  ).toBe(200);
  const empty = failedJob(input);
  await page.goto(origin + empty);
  await page.getByRole("link", { name: zipLabel }).waitFor();
  expect(await both.isVisible()).toBe(false);
  await page.goto(origin + jobPath);
  await page.locator("#app-job-detail details.menu > summary").click();
  await both.waitFor();

  // Edited in a Project, so only the revision offers this Source.
  database.raw
    .prepare("UPDATE sources SET one_off_download=0 WHERE id=?")
    .run(input.id);
  await page.reload();
  await page.getByText("You can’t save these input files here.").waitFor();
  expect(await both.count()).toBe(0);
  const { projectId, revisionId, timestamp } = saveRevision(database, input.id);
  database.raw
    .prepare("UPDATE jobs SET project_revision_id=? WHERE id=?")
    .run(revisionId, id);
  await page.goto(origin + jobPath);
  await page.locator("#app-job-detail details.menu > summary").click();
  const [saved] = await Promise.all([
    page.waitForEvent("download"),
    both.click(),
  ]);
  const bundle = await readZipBytes(await readFile(await saved.path()));
  expect(bundle.get("source.zip")).toEqual(input.zip);
  expect(bundle.get("compile.log")).toEqual(logBytes);
  await saved.delete();
  await page.goto(`${origin}/app/projects/${projectId}/`);
  await page.locator("#revisions summary").click();
  await downloaded(
    page.getByRole("link", { name: zipLabel }),
    `${revisionId}.zip`,
    input.zip,
  );

  database.raw
    .prepare("UPDATE sources SET one_off_download=1 WHERE id=?")
    .run(input.id);
  database.raw
    .prepare("UPDATE projects SET deleted_at=? WHERE id=?")
    .run(timestamp, projectId);
  await page.goto(origin + jobPath);
  await page.getByRole("link", { name: zipLabel }).waitFor();
  const [denied] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "HEAD" &&
        response.url().endsWith("/archive?includeSource=true"),
    ),
    page.locator("#app-job-detail details.menu > summary").click(),
  ]);
  expect(denied.status()).toBe(404);
  expect(await both.isVisible()).toBe(false);
  await page.goto(origin + input.path);
  await page.getByRole("link", { name: zipLabel }).waitFor();
  const row = page.locator(`#app-source-jobs tr:has(a[href="${jobPath}"])`);
  await row.locator(".outputs .actions").waitFor({ state: "attached" });
  expect(await row.locator("[data-bundle]").count()).toBe(0);
});

it.each([
  { position: "on the appended page", initial: 11, conversions: 0 },
  { position: "pushed below a full page", initial: 10, conversions: 1 },
  {
    position: "pushed below page one before loading more",
    initial: 11,
    conversions: 3,
  },
])(
  "revokes only the removed project's history ZIP for a Job $position",
  async ({ initial, conversions }) => {
    const { database, origin, openPage, source, failedJob, output } =
      await fixture();
    const page = await openPage(userId);
    const input = await source([tex]);
    // Creation times tie, so descending ID determines the page boundary.
    const paths = Array.from({ length: initial }, () => failedJob(input))
      .sort()
      .reverse();
    const saved = paths[conversions ? 9 : 10];
    const valid = paths[8];
    const [mismatch, wrongSize, wrongSavedSize] = paths;
    assert.ok(saved && mismatch && valid && wrongSize && wrongSavedSize);
    const { projectId, revisionId, timestamp } = saveRevision(
      database,
      input.id,
    );
    const attach = database.raw.prepare(
      "UPDATE jobs SET project_revision_id=?,entrypoint=? WHERE id=?",
    );
    attach.run(revisionId, tex.path, saved.split("/")[3] ?? "");
    attach.run(revisionId, "other.tex", mismatch.split("/")[3] ?? "");
    attach.run(revisionId, tex.path, wrongSavedSize.split("/")[3] ?? "");
    const pdf = Buffer.from("%PDF-1.7\n");
    const svg = Buffer.from("<svg/>");
    await output(saved, pdf, "pdf", "result.pdf");
    await output(saved, svg, "svg", "svg/objects/math-000001.svg");
    await output(mismatch, pdf, "pdf", "result.pdf");
    for (const path of [wrongSize, wrongSavedSize]) {
      database.raw
        .prepare("UPDATE jobs SET source_size=source_size+1 WHERE id=?")
        .run(path.split("/")[3] ?? "");
      await output(path, pdf, "pdf", "result.pdf");
    }
    const log = Buffer.from("retained log");
    await output(valid, log);

    const probes: string[] = [];
    let reads = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/archive?includeSource=true"))
        probes.push(request.url());
      if (request.url().includes("/app/api/v1/jobs?")) reads++;
    });
    await page.goto(origin + input.path);
    const history = page.locator("#app-source-jobs");
    const row = (path: string) => history.locator(`tr:has(a[href="${path}"])`);
    const bundle = (path: string) => row(path).locator("[data-bundle]");
    const refresh = () =>
      page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
    await bundle(valid).waitFor();
    for (const path of [mismatch, wrongSize, wrongSavedSize]) {
      await row(path).getByRole("link", { name: "Save PDF" }).waitFor();
      expect(await bundle(path).count()).toBe(0);
    }
    const next = history.getByRole("button", { name: "Next page" });
    for (let index = 0; index < conversions; index++) {
      await bundle(saved).waitFor();
      const newer = failedJob(input);
      database.raw
        .prepare("UPDATE jobs SET created_at=? WHERE id=?")
        .run(
          new Date(Date.parse(futureDeadline) + index).toISOString(),
          newer.split("/")[3] ?? "",
        );
      reads = 0;
      await refresh();
      await row(newer).waitFor();
      expect(reads).toBeLessThanOrEqual(2);
      expect(await bundle(saved).isVisible()).toBe(true);
      expect(await bundle(valid).isVisible()).toBe(true);
      paths.unshift(newer);
    }
    if (initial > 10) {
      await next.click();
      await next.waitFor({ state: "detached" });
    }
    expect(
      await history
        .locator(".main a")
        .evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
    ).toEqual(paths);
    await bundle(saved).waitFor();
    await row(saved).locator("summary").press("Enter");
    database.raw
      .prepare("UPDATE projects SET deleted_at=? WHERE id=?")
      .run(timestamp, projectId);
    await refresh();
    await bundle(saved).waitFor({ state: "detached" });
    expect(await history.locator("tbody tr").count()).toBe(paths.length);
    expect(probes).toEqual([]);
    await downloaded(
      row(saved).getByRole("link", { name: "math-000001.svg" }),
      "math-000001.svg",
      svg,
    );
    await downloaded(
      row(saved).getByRole("link", { name: "Save PDF" }),
      "result.pdf",
      pdf,
    );
    await downloaded(
      page.getByRole("link", { name: zipLabel }),
      `${input.id}.zip`,
      input.zip,
    );
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      bundle(valid).click(),
    ]);
    const files = await readZipBytes(await readFile(await download.path()));
    expect(files.get("source.zip")).toEqual(input.zip);
    expect(files.get("compile.log")).toEqual(log);
    await download.delete();
  },
);

it("refreshes old results and pending conversions after a burst larger than 100 Jobs", async () => {
  const { database, origin, openPage, source, failedJob, output } =
    await fixture();
  const page = await openPage(userId);
  const input = await source([tex]);
  const paths = Array.from({ length: 11 }, () => failedJob(input))
    .sort()
    .reverse();
  const changed = paths[8];
  const valid = paths[9];
  assert.ok(changed && valid);
  const pdf = Buffer.from("%PDF-1.7\n");
  await output(changed, pdf, "pdf", "result.pdf");
  await output(valid, Buffer.from("retained log"));
  await page.goto(origin + input.path);
  const history = page.locator("#app-source-jobs");
  const row = (path: string) => history.locator(`tr:has(a[href="${path}"])`);
  const bundle = (path: string) => row(path).locator("[data-bundle]");
  await bundle(changed).waitFor();
  await bundle(valid).waitFor();
  const focused = row(valid).locator(".main a");
  await focused.focus();

  const reads: number[] = [];
  const probes: string[] = [];
  const conditional: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/app/api/v1/jobs/")) probes.push(url.href);
    if (url.pathname !== "/app/api/v1/jobs") return;
    reads.push(Number(url.searchParams.get("pageSize")));
    if (request.headers()["if-none-match"]) conditional.push(url.href);
  });
  const refresh = () => {
    reads.length = 0;
    conditional.length = 0;
    return page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
  };
  const newer = Array.from({ length: 115 }, () => failedJob(input)).sort();
  const pending = newer[0];
  assert.ok(pending);
  const move = database.raw.prepare("UPDATE jobs SET created_at=? WHERE id=?");
  for (const path of newer) move.run(futureDeadline, path.split("/")[3] ?? "");
  database.raw
    .prepare(
      "UPDATE jobs SET status='canceled',source_size=source_size+1 WHERE id=?",
    )
    .run(changed.split("/")[3] ?? "");
  await refresh();
  const reveal = page.getByRole("button", { name: "New conversions (115)" });
  await reveal.waitFor();
  expect(reads.length).toBeLessThanOrEqual(3);
  expect(reads.every((size) => size > 0 && size <= 100)).toBe(true);
  expect(conditional.some((url) => url.includes("cursor="))).toBe(false);
  expect(await history.locator("tbody tr").count()).toBe(10);
  expect(
    await history.getByRole("button", { name: "Next page" }).isVisible(),
  ).toBe(true);
  expect(await focused.evaluate((el) => document.activeElement === el)).toBe(
    true,
  );
  expect(await row(changed).locator(".state").innerText()).toBe("Canceled");
  expect(await bundle(changed).count()).toBe(0);
  expect(await bundle(valid).isVisible()).toBe(true);

  // A cursor loop must leave the previous rows intact and hide unverified ZIPs.
  await page.route(
    "**/app/api/v1/jobs?*&cursor=*",
    (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      return route.fulfill({
        json: {
          items: [
            {
              id: pending.split("/")[3],
              sourceId: input.id,
              createdAt: futureDeadline,
            },
          ],
          hasMore: true,
          nextCursor: cursor,
        },
      });
    },
    { times: 1 },
  );
  await refresh();
  await page.locator("#app-source-jobs[data-history-stale]").waitFor();
  expect(reads).toHaveLength(2);
  expect(await bundle(valid).isVisible()).toBe(false);
  expect(
    await row(changed).getByRole("link", { name: "Save PDF" }).isVisible(),
  ).toBe(true);

  // Only rows beyond the first 100 change while the new arrivals are pending.
  await output(pending, Buffer.from("new log"));
  database.raw
    .prepare("UPDATE jobs SET deleted_at=? WHERE id=?")
    .run(oldDeadline, paths[0]?.split("/")[3] ?? "");
  await refresh();
  await history.getByText("Deleted", { exact: true }).waitFor();
  expect(reads.length).toBeLessThanOrEqual(2);
  expect(conditional).toEqual([]);
  expect(probes).toEqual([]);
  await reveal.click();
  // The eleventh old Job fills the gap left by the deleted row.
  expect(await history.locator("tbody tr").count()).toBe(126);
  expect(await bundle(pending).isVisible()).toBe(true);
  expect(await bundle(valid).isVisible()).toBe(true);
  await downloaded(
    row(changed).getByRole("link", { name: "Save PDF" }),
    "result.pdf",
    pdf,
  );
});

it("hides history ZIPs on a failed history or Source refresh and restores them after recovery", async () => {
  const { origin, openPage, source, failedJob, output } = await fixture();
  const page = await openPage(userId);
  const input = await source([tex]);
  await output(
    failedJob(input),
    Buffer.from("%PDF-1.7\n"),
    "pdf",
    "result.pdf",
  );
  await page.goto(origin + input.path);
  const history = page.locator("#app-source-jobs");
  const bundle = history.locator("[data-bundle]");
  await bundle.waitFor();
  const refresh = () =>
    page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  for (const url of ["**/app/api/v1/jobs?*", origin + input.apiPath]) {
    await page.route(url, (route) => route.fulfill({ status: 503, json: {} }), {
      times: 1,
    });
    await refresh();
    await bundle.waitFor({ state: "hidden" });
    expect(
      await history.getByRole("link", { name: "Save PDF" }).isVisible(),
    ).toBe(true);
    expect(await page.getByRole("link", { name: zipLabel }).isVisible()).toBe(
      true,
    );
    await refresh();
    await bundle.waitFor();
  }
});

it("shows one connection notice while the input and history reconnect", async () => {
  const { origin, openPage, source } = await fixture();
  const page = await openPage(userId);
  const input = await source([tex]);
  await page.goto(origin + input.path);
  await page
    .locator("#app-source-jobs[data-source-ready]")
    .getByText(appCatalog("en").noConversionHistory)
    .waitFor();
  const urls = ["**/app/api/v1/jobs?*", origin + input.apiPath];
  const refresh = () =>
    page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  for (const url of urls)
    await page.route(url, (route) => route.fulfill({ status: 503, json: {} }));
  const bars = page.locator("[data-conversion-connection]:visible");
  await refresh();
  await page
    .locator("#app-source-jobs[data-history-stale]:not([data-source-ready])")
    .waitFor({ state: "attached" });
  await refresh();
  await expect
    .poll(() => page.locator('[data-conversion-connection="offline"]').count())
    .toBe(2);
  expect(await bars.count()).toBe(1);
  for (const url of urls) await page.unroute(url);
  await refresh();
  await expect
    .poll(() =>
      page.locator('[data-conversion-connection="recovered"]').count(),
    )
    .toBe(2);
  expect(await bars.allInnerTexts()).toEqual([appCatalog("en").backOnline]);
});

it("shows a single file for a standalone Source and localizes its unavailable reasons", async () => {
  const { database, origin, openPage, source } = await fixture();
  const page = await openPage(userId, "ja");
  const input = await source([tex]);
  await page.goto(origin + input.path);
  await page.getByRole("heading", { name: "main.tex" }).waitFor();
  await page
    .locator("#app-source-jobs")
    .getByText("変換履歴はありません。")
    .waitFor();
  await page.getByText(/^.+まで保存 \(サーバー設定\)$/).waitFor();
  await downloaded(
    page.getByRole("link", { name: "保存: main.tex" }),
    "main.tex",
    tex.bytes,
  );
  const zip = page.getByRole("link", { name: "ZIPで保存" });
  database.raw
    .prepare("UPDATE sources SET expires_at=? WHERE id=?")
    .run(oldDeadline, input.id);
  // The page still has a link from its earlier metadata read.
  await zip.click();
  await page.waitForURL(origin + input.path + "?download=expired");
  await page
    .getByText("入力ファイルの保存期限が切れました", { exact: true })
    .waitFor();
  expect(await zip.count()).toBe(0);
  database.sources.transition(
    input.id,
    ["ready"],
    "deleted",
    new Date().toISOString(),
  );
  await page.goto(origin + input.path);
  await page
    .getByText("入力ファイルは削除済み、または削除中です。", { exact: true })
    .waitFor();
  expect(await zip.count()).toBe(0);
  const ineligible = await source([tex]);
  database.raw
    .prepare("UPDATE sources SET one_off_download=0 WHERE id=?")
    .run(ineligible.id);
  await page.goto(origin + ineligible.path);
  await page
    .getByText("この変換の入力ファイルはここからは保存できません。", {
      exact: true,
    })
    .waitFor();
  expect(await zip.count()).toBe(0);
  const denied = await page.request.get(
    origin + ineligible.apiPath + "/archive",
  );
  expect(denied.status()).toBe(404);
});

it("requires browser authentication and hides a foreign Source from an administrator", async () => {
  const { origin, openPage, source } = await fixture();
  await openPage(userId);
  const input = await source([tex]);
  const visitor = await openPage(outsiderId);
  await visitor.goto(origin + input.path);
  await visitor.getByText(unavailableMessage, { exact: true }).waitFor();
  expect(await visitor.getByRole("link", { name: zipLabel }).count()).toBe(0);
  const unknownPath = `/app/api/v1/sources/${newId("source")}`;
  for (const suffix of ["", "/archive", "/file?path=main.tex"]) {
    // The replies differ only in the ID that identifies each request.
    const headers = { "X-Request-Id": "foreign-source" };
    const foreign = await visitor.request.get(origin + input.apiPath + suffix, {
      headers,
    });
    const missing = await visitor.request.get(origin + unknownPath + suffix, {
      headers,
    });
    expect(foreign.status()).toBe(404);
    expect(await foreign.json()).toEqual(await missing.json());
  }
  await visitor.context().clearCookies();
  for (const suffix of ["", "/archive", "/file?path=main.tex"]) {
    const signedOut = await visitor.request.get(
      origin + input.apiPath + suffix,
    );
    expect(signedOut.status()).toBe(401);
  }
});

it("downloads individual files from both pages for a Source backfilled by migration 003", async () => {
  const jobId = newId("job");
  const sourceId = `source_${jobId.slice("job_".length)}`;
  const chapter = {
    path: "parts/intro.tex",
    bytes: Buffer.from("Introduction\n"),
  };
  const zip = zipStoredFiles(
    [tex, chapter].map(({ path, bytes }) => ({ name: path, bytes })),
  );
  const { database, origin, openPage } = await fixture(
    async ({ raw }, storageRoot) => {
      raw.exec(
        await readFile(
          new URL("../../deploy/migrations/001_initial.sql", import.meta.url),
          "utf8",
        ),
      );
      raw
        .prepare(
          `INSERT INTO users(id,access_subject,email,display_name,role,created_by,created_at,updated_at)
      VALUES (?,'legacy-subject','legacy@example.test','Legacy user','user','test',?,?)`,
        )
        .run(userId, oldDeadline, oldDeadline);
      raw
        .prepare(
          `INSERT INTO service_accounts(id,owner_user_id,name,client_type,created_at,updated_at)
      VALUES ('sa_legacy',?,'Legacy','generic',?,?)`,
        )
        .run(userId, oldDeadline, oldDeadline);
      raw
        .prepare(
          `INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
      VALUES ('key_legacy','sa_legacy','Legacy','legacy','hash','v1','["render:create"]',?,'test')`,
        )
        .run(oldDeadline);
      raw
        .prepare(
          `INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,completed_at)
      VALUES (?,?,'sa_legacy','key_legacy','failed','legacy',?,?,?,?,?)`,
        )
        .run(
          jobId,
          userId,
          zip.length,
          sha256Hex(zip),
          oldDeadline,
          oldDeadline,
          oldDeadline,
        );
      const archive = join(storageRoot, "jobs", jobId, "input", "source.zip");
      await mkdir(dirname(archive), { recursive: true });
      await writeFile(archive, zip);
    },
  );
  expect(database.sources.get(sourceId)).toMatchObject({ paths_json: null });

  const page = await openPage(userId);
  await page.goto(`${origin}/app/jobs/${jobId}/`);
  await page
    .getByText("No fixed expiry while the source is in use. (Used by a job)")
    .waitFor();
  await downloaded(
    page.getByRole("link", { name: "Download main.tex" }),
    "main.tex",
    tex.bytes,
  );
  await page.getByRole("link", { name: "Source details" }).click();
  await page.waitForURL(`${origin}/app/sources/${sourceId}/`);
  await downloaded(
    page.getByRole("link", { name: `Save: ${chapter.path}` }),
    "intro.tex",
    chapter.bytes,
  );
  expect(database.sources.get(sourceId)?.paths_json).toBeNull();
});

it.each(["missing", "changed"] as const)(
  "hides broken links after a %s archive download fails",
  async (failure) => {
    const { origin, openPage, source, failedJob } = await fixture();
    const page = await openPage(userId);
    const input = await source([tex]);
    const zip = page.getByRole("link", { name: zipLabel });
    const file = page.getByRole("link", {
      name: /^(?:Save:|Download) main\.tex$/,
    });
    const problem = page
      .getByRole("status")
      .filter({ hasText: unavailableMessage });
    await page.goto(origin + input.path);
    await zip.waitFor();
    if (failure === "missing") await unlink(input.archivePath);
    else {
      const changed = Buffer.from(input.zip);
      changed[0] = changed.readUInt8(0) ^ 1;
      await writeFile(input.archivePath, changed);
    }
    await zip.click();
    await page.waitForURL(origin + input.path + "?download=unavailable");
    await problem.waitFor();
    expect(await zip.count()).toBe(0);
    expect(await file.count()).toBe(0);
    for (const path of [input.path, failedJob(input)]) {
      await page.goto(origin + path);
      await problem.waitFor();
      expect(await zip.count()).toBe(0);
      expect(await file.count()).toBe(0);
    }
  },
);

it.each(["projects", "render-tickets"])(
  "keeps an uploaded Source downloadable when %s rejects the submission",
  async (endpoint) => {
    const { database, origin, openPage } = await fixture();
    const page = await openPage(userId);
    await page.route(`${origin}/app/api/v1/${endpoint}`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fulfill({
        status: 503,
        json: { error: { code: "MAINTENANCE" } },
      });
    });
    await page.goto(`${origin}/app/`);
    await page.locator("#app-files").setInputFiles({
      name: tex.path,
      mimeType: "text/x-tex",
      buffer: tex.bytes,
    });
    await page.locator("#app-render-start").click();
    const card = page.locator(".render-result-card");
    await card
      .getByText("main.tex: Could not start conversion.", { exact: true })
      .waitFor();
    const input = database.sources.list()[0];
    assert.ok(input);
    expect(input.status).toBe("ready");
    expect(
      database.raw.prepare("SELECT COUNT(*) AS count FROM jobs").get(),
    ).toEqual({ count: 0 });
    await downloaded(
      card.getByRole("link", { name: zipLabel }),
      `${input.id}.zip`,
      Buffer.from(zipSingleTex(tex.bytes)),
    );
    await downloaded(
      card.getByRole("link", { name: "Download main.tex" }),
      "main.tex",
      tex.bytes,
    );
  },
);

it.each([
  [
    "Asia/Tokyo",
    "2026-12-28",
    "2026-12-27T15:00:00.000Z",
    "2026-12-28T15:00:00.000Z",
    "JST (GMT+9)",
  ],
  [
    "America/Los_Angeles",
    "2026-12-28",
    "2026-12-28T08:00:00.000Z",
    "2026-12-29T08:00:00.000Z",
    "GMT-8",
  ],
  [
    "America/New_York",
    "2026-03-08",
    "2026-03-08T05:00:00.000Z",
    "2026-03-09T04:00:00.000Z",
    "GMT-4",
  ],
  [
    "America/New_York",
    "2026-11-01",
    "2026-11-01T04:00:00.000Z",
    "2026-11-02T05:00:00.000Z",
    "GMT-5",
  ],
] as const)(
  "searches one local day in %s on %s",
  async (zone, day, start, end, offset) => {
    const { origin, openPage, source, database } = await fixture();
    const page = await openPage(userId, "en", zone);
    await page.setViewportSize({ width: 320, height: 800 });
    const times = [
      Date.parse(start) - 1,
      Date.parse(start),
      Date.parse(end) - 1,
      Date.parse(end),
    ];
    const paths: string[] = [];
    for (const [index, time] of times.entries()) {
      const input = await source([
        { ...tex, bytes: Buffer.from("sample" + String(index)) },
      ]);
      database.raw
        .prepare("UPDATE sources SET created_at=? WHERE id=?")
        .run(new Date(time).toISOString(), input.id);
      paths.push(input.path);
    }
    const requested = page.waitForRequest((req) =>
      req.url().includes("/storage-usage?"),
    );
    await page.goto(origin + "/app/storage/?inputs=true&date=" + day);
    const params = new URL((await requested).url()).searchParams;
    expect(params.get("createdFrom")).toBe(start);
    expect(params.get("createdBefore")).toBe(end);
    expect(params.has("date")).toBe(false);
    const links = page.locator("#inputs a");
    await links.first().waitFor();
    expect(
      await links.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("href")),
      ),
    ).toEqual([paths[2], paths[1]]);
    const localDay = day.split("-").slice(1).join("/") + "/" + day.slice(0, 4);
    for (const [index, text] of (await links.allInnerTexts()).entries()) {
      expect(text).toContain(localDay);
      expect(text).not.toMatch(/GMT|UTC/);
      const expected =
        zone === "Asia/Tokyo"
          ? ["", ""]
          : day === "2026-03-08"
            ? ["②", "①"]
            : day === "2026-11-01"
              ? ["①", "②"]
              : ["①", "①"];
      expect(text.match(/[①②]/)?.[0] ?? "").toBe(expected[index]);
    }
    for (const width of [320, 1200]) {
      await page.setViewportSize({ width, height: 800 });
      const label = page.locator("main .tz");
      expect(await label.isVisible()).toBe(true);
      expect(await label.innerText()).toContain(offset);
      expect(await page.locator("main .tz").count()).toBe(1);
    }
  },
);

it("distinguishes both local 1:30 times when the clocks go back", async () => {
  const { origin, openPage, source, database } = await fixture();
  const page = await openPage(userId, "en", "America/New_York");
  for (const hour of ["05", "06"]) {
    const input = await source([{ ...tex, bytes: Buffer.from(hour) }]);
    database.raw
      .prepare("UPDATE sources SET created_at=? WHERE id=?")
      .run(`2026-11-01T${hour}:30:00.000Z`, input.id);
  }
  for (const filter of ["date=2026-11-01", "fileName=main"]) {
    await page.goto(origin + "/app/storage/?inputs=true&" + filter);
    const links = page.locator("#inputs a");
    await links.first().waitFor();
    const times = filter.startsWith("fileName")
      ? page.locator("#inputs td:nth-child(2)")
      : links;
    expect(await page.locator("main .tz").innerText()).toBe(
      "Times in ① EST (GMT-5), ② EDT (GMT-4)",
    );
    expect(await times.allInnerTexts()).toEqual([
      expect.stringMatching(/\b0?1:30\s*AM\s*①/),
      expect.stringMatching(/\b0?1:30\s*AM\s*②/),
    ]);
  }
});

it("sets search values only on the fields and explains missing names even on an empty page", async () => {
  const { origin, openPage, source, database } = await fixture();
  const page = await openPage(userId);
  const input = await source([tex]);
  database.raw
    .prepare("UPDATE sources SET paths_json=NULL WHERE id=?")
    .run(input.id);
  const values = {
    fileName: '"><b id="injected">',
    project: 'Paper " & <x>',
    date: "2026-01-02",
  };
  await page.goto(
    origin +
      "/app/storage/?inputs=true&" +
      new URLSearchParams(values).toString(),
  );
  await page.locator("#no-inputs").waitFor();
  expect(await page.locator("#no-inputs").innerText()).toBe(
    "No matching items.",
  );
  expect(await page.locator("#search-notice").innerText()).toBe("");
  for (const [name, value] of Object.entries(values)) {
    const field = page.locator('input[name="' + name + '"]');
    expect(await field.inputValue()).toBe(value);
    expect(await field.getAttribute("value")).toBeNull();
  }
  expect(await page.locator("#injected").count()).toBe(0);
  await page.goto(origin + "/app/storage/?inputs=true&fileName=main");
  await page
    .getByText("One source could not be searched by file name.")
    .waitFor();
  expect(await page.locator("#inputs a").count()).toBe(0);
  expect(await page.locator("#no-inputs").isHidden()).toBe(true);
  const notice = await page.locator("#search-notice").innerText();
  expect(notice).toContain("No matches among the sources we could search.");
  expect(notice).toContain(
    "This page’s count covers sources with no recorded file names.",
  );
  expect(notice).toContain(
    "Remove the file name filter and search by creation date or project.",
  );
});

it("explains missing names alongside matches without saying the page is empty", async () => {
  const { origin, openPage, source, database } = await fixture();
  const page = await openPage(userId, "ja");
  const skipped = await source([tex]);
  database.raw
    .prepare("UPDATE sources SET paths_json=NULL WHERE id=?")
    .run(skipped.id);
  const match = await source([{ ...tex, bytes: Buffer.from("match") }]);
  await page.goto(origin + "/app/storage/?inputs=true&fileName=main");
  const link = page.locator("#inputs a");
  await link.waitFor();
  expect(await link.getAttribute("href")).toBe(match.path);
  const notice = await page.locator("#search-notice").innerText();
  expect(notice).toContain("1件");
  expect(notice).toContain("今回調べた中に、ファイル名の記録がなく");
  expect(notice).toContain(
    "ファイル名の指定を外し、作成日かプロジェクト名で検索",
  );
  expect(notice).not.toContain("見つかりませんでした");
  expect(await page.locator("#no-inputs").isHidden()).toBe(true);
});

it.each(["ja", "en"] as const)(
  "keeps the matched path and creation time in separate cells in %s",
  async (locale) => {
    const { origin, openPage, source, failedJob, output } = await fixture();
    const page = await openPage(userId, locale);
    const labels = appCatalog(locale);
    const input = await source([tex, { ...tex, path: "chapter/main.tex" }]);
    const job = failedJob(input);
    await output(job, Buffer.from("%PDF-1.7"), "pdf", "result.pdf");
    await page.goto(origin + "/app/storage/?inputs=true&fileName=chapter");
    const row = page.locator("#inputs tr");
    await row.waitFor();
    expect(
      await page.locator("table:has(#inputs) th").allTextContents(),
    ).toEqual([
      locale === "ja" ? "ファイル名" : "File name",
      labels.createdTime,
      labels.storageStatus,
      labels.storageSize,
    ]);
    const link = row.locator("td").first().locator("a");
    expect(await link.getAttribute("href")).toBe(input.path);
    expect(await row.textContent()).not.toContain(input.id.slice(-8));
    expect(await row.locator("td").nth(1).textContent()).toBeTruthy();
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await link.innerText()).toContain("chapter/main.tex");
      expect(await row.locator("td").nth(1).isVisible()).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
    await link.press("Enter");
    await page.waitForURL(origin + input.path);
    const history = page.locator("#app-source-jobs");
    const saved = history.locator("tbody tr");
    await saved.locator(".outputs [download]").first().waitFor();
    expect(await history.locator("th").nth(4).textContent()).toBe(
      labels.storageStatus,
    );
    expect(await saved.locator("td").nth(4).textContent()).toBeTruthy();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await saved.locator("td").nth(4).isVisible()).toBe(true);
      expect(
        await history.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    }
  },
);

it("finds an owned input linked to a project by path, name and UTC day", async () => {
  const { origin, openPage, source, database } = await fixture();
  const page = await openPage(userId);
  const chapter = { ...tex, path: "章/図+1.tex" };
  const input = await source([tex, chapter]);
  const timestamp = database.sources.get(input.id)?.created_at;
  assert.ok(timestamp);
  const projectId = newId("project");
  database.projects.insert({
    id: projectId,
    ownerUserId: userId,
    displayName: "Paper & notes",
    timestamp,
  });
  database.projects.insertRevision({
    id: newId("revision"),
    projectId,
    sourceId: input.id,
    displayName: "First",
    originalFilename: "source.zip",
    entrypoint: tex.path,
    timestamp,
  });
  await page.goto(origin + "/app/storage/?inputs=true");
  await page.locator("#no-inputs").waitFor();
  await page
    .getByRole("heading", { name: "Inputs outside projects" })
    .waitFor();
  await page.locator('input[name="fileName"]').fill("図+1");
  await page.locator('input[name="project"]').fill("Paper &");
  await page.locator('input[name="date"]').fill(timestamp.slice(0, 10));
  await page.locator("form.filter-bar button").click();
  const link = page.locator("#inputs a").filter({ hasText: chapter.path });
  await link.waitFor();
  expect(await link.getAttribute("href")).toBe(input.path);
  const headings = await page
    .locator("table:has(#inputs) thead th")
    .allTextContents();
  expect(headings[0]).toBe("File name");
  expect(
    await page
      .getByRole("searchbox", { name: "File name or path" })
      .inputValue(),
  ).toBe("図+1");
  expect(headings[1]).toContain("Created");
  expect(headings[2]).toBe("Storage status");
  expect((await page.locator("main").innerText()).match(/UTC/g)).toHaveLength(
    1,
  );
  expect(await page.locator("#inputs").innerText()).toContain(
    "No deadline, Saved input",
  );
  await link.click();
  await page.waitForURL(origin + input.path);
});

it.each(["cross-site", "same-site"])(
  "rejects native download navigation from a %s external origin",
  async (site) => {
    const { database, origin, openPage, source } = await fixture();
    const page = await openPage(userId);
    const context = page.context();
    const externalPage = await context.newPage();
    const input = await source([tex]);
    const createLease = vi.spyOn(database.sources, "createLease");
    onTestFinished(() => {
      createLease.mockRestore();
    });
    const external =
      site === "cross-site" ? "https://external.test/" : "https://127.0.0.1/";
    for (const suffix of ["/archive", "/file?path=main.tex"]) {
      const downloadUrl = origin + input.apiPath + suffix;
      await externalPage.route(
        external,
        (route) =>
          route.fulfill({
            contentType: "text/html",
            body: `<a href="${downloadUrl}" target="_blank" rel="noopener">Open link</a>`,
          }),
        { times: 1 },
      );
      await externalPage.goto(external);
      // A fresh tab avoids WebKit's provisional target collision when the
      // cross-site navigation also changes the opener policy.
      const [response] = await Promise.all([
        context.waitForEvent("response", {
          predicate: (response) => response.url() === downloadUrl,
        }),
        externalPage.getByRole("link", { name: "Open link" }).click(),
      ]);
      expect(response.request().isNavigationRequest()).toBe(true);
      expect(await response.request().headerValue("sec-fetch-site")).toBe(site);
      expect(await response.request().headerValue("cookie")).toContain(
        `${SESSION_COOKIE}=`,
      );
      expect(response.status()).toBe(403);
      expect(response.headers()["content-disposition"]).toBeUndefined();
      expect(await response.json()).toMatchObject({
        error: { code: "CROSS_SITE_REJECTED" },
      });
      expect(createLease).not.toHaveBeenCalled();
    }
    await page.goto(origin + input.path);
    await downloaded(
      page.getByRole("link", { name: zipLabel }),
      `${input.id}.zip`,
      input.zip,
    );
  },
);

it.each([true, false])(
  "updates the same live region after loading Source metadata (ready: %s)",
  async (ready) => {
    const { origin, openPage, source } = await fixture();
    const page = await openPage(userId);
    const input = await source([tex]);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(origin + input.apiPath, async (route) => {
      await gate;
      if (ready) await route.continue();
      else await route.fulfill({ status: 503, json: {} });
    });
    const status = page.locator("#app-source-detail").getByRole("status");
    let original;
    try {
      await Promise.all([
        page.waitForRequest(origin + input.apiPath),
        page.goto(origin + input.path),
      ]);
      expect(await status.textContent()).toBe("Loading…");
      original = await status.elementHandle();
    } finally {
      release();
    }
    await expect
      .poll(() => status.textContent())
      .toMatch(
        ready
          ? /Source files available until .+ \(Host setting\)/
          : unavailableMessage,
      );
    expect(
      await status.evaluate(
        (current, initial) => current === initial,
        original,
      ),
    ).toBe(true);
  },
);
