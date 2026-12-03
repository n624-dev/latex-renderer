import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Browser, Locator } from "playwright";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import {
  ApiKeyService,
  BrowserAuthenticationService,
  CSRF_COOKIE,
  SESSION_COOKIE,
} from "@latex-renderer/auth";
import { RendererDatabase } from "@latex-renderer/database";
import {
  DEFAULT_RESOURCE_LIMITS,
  newId,
  sha256Hex,
} from "@latex-renderer/shared";
import { TicketService } from "@latex-renderer/ticket";
import { createAdminApp } from "../../apps/admin-api/src/app.js";
import { createWebApp } from "../../apps/admin-web/src/app.js";
import { zipStoredFiles } from "../../apps/admin-web/src/assets/render-script.js";
import type { ClientDistribution } from "../../apps/admin-web/src/client-distribution.js";
import { createRendererApp } from "../../apps/renderer-api/src/app.js";
import { ingressTlsFixture } from "../fixtures/server-ingress.js";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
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
let browser: Browser | undefined;
beforeAll(async () => {
  browser = await launchTestBrowser();
});
afterAll(async () => {
  await browser?.close();
});

async function fixture() {
  const tls = ingressTlsFixture();
  const database = new RendererDatabase(":memory:");
  const server = createServer({ key: tls.key, cert: tls.certificate });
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
    void (async () => {
      const url = new URL(incoming.url ?? "/", origin);
      const method = incoming.method ?? "GET";
      const cancel = new AbortController();
      outgoing.on("close", () => cancel.abort());
      const forwarded = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined)
          forwarded.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      const request = new Request(url, {
        method,
        headers: forwarded,
        signal: cancel.signal,
        ...(method === "POST" && {
          body: new Uint8Array(await readFixtureBody(incoming)),
        }),
      });
      const app = /^\/(?:app\/api|auth)\//.test(url.pathname)
        ? api
        : url.pathname.startsWith("/api/")
          ? renderer
          : web;
      const response = await app.fetch(request);
      const headers = Object.fromEntries(response.headers);
      delete headers["set-cookie"];
      outgoing.writeHead(response.status, {
        ...headers,
        "Set-Cookie": response.headers.getSetCookie(),
      });
      if (response.body)
        await pipeline(
          Readable.fromWeb(
            response.body as Parameters<typeof Readable.fromWeb>[0],
          ),
          outgoing,
        );
      else outgoing.end();
    })().catch((error: unknown) =>
      outgoing.destroy(error instanceof Error ? error : undefined),
    );
  });

  async function openPage(id: string, locale = "en") {
    if (!browser) throw new Error("Browser not started");
    const testBrowser = browser;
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
    const page = await newTestPage(testBrowser, {
      locale,
      ignoreHTTPSErrors: true,
    });
    onTestFinished(() => page.close());
    await page.context().addCookies([
      {
        name: SESSION_COOKIE,
        value: session.token,
        url: origin,
        secure: true,
        httpOnly: true,
      },
      {
        name: CSRF_COOKIE,
        value: session.csrfToken,
        url: origin,
        secure: true,
      },
    ]);
    return page;
  }

  async function source(
    files: readonly (typeof tex)[],
    expiresAt = futureDeadline,
  ) {
    const id = newId("source");
    const zip = zipStoredFiles(
      files.map(({ path, bytes }) => ({ name: path, bytes })),
    );
    const storageKey = `sources/${id}/source.zip`;
    await mkdir(dirname(join(tls.root, storageKey)), { recursive: true });
    await writeFile(join(tls.root, storageKey), zip);
    const sha256 = sha256Hex(zip);
    database.sources.insertReserved({
      id,
      ownerUserId: userId,
      size: zip.length,
      sha256,
      storageKey,
      timestamp,
      expiresAt,
      oneOffDownload: true,
    });
    database.sources.transition(id, ["reserved"], "ready", timestamp, {
      uploaded_at: timestamp,
      paths_json: JSON.stringify(files.map(({ path }) => path)),
    });
    return {
      id,
      zip: Buffer.from(zip),
      sha256,
      apiPath: `/app/api/v1/sources/${id}`,
      path: `/app/sources/${id}/`,
    };
  }

  function failedJob(input: Awaited<ReturnType<typeof source>>) {
    const id = newId("job");
    const principal = database.transaction(() =>
      database.webPrincipals.ensure(userId),
    );
    database.jobs.insertReserved({
      id,
      userId,
      serviceAccountId: principal.service_account_id,
      apiKeyId: principal.api_key_id,
      rendererVersion: "test",
      sourceId: input.id,
      sourceSize: input.zip.length,
      sourceSha256: input.sha256,
      timestamp,
      reservedOutputBytes: 0,
    });
    database.transitionJob(id, ["reserved"], "failed", {
      completed_at: timestamp,
    });
    return `/app/jobs/${id}/`;
  }

  return { database, origin, openPage, source, failedJob };
}

async function downloaded(link: Locator, filename: string, bytes: Buffer) {
  const [download] = await Promise.all([
    link.page().waitForEvent("download"),
    link.click(),
  ]);
  // Chromium normalizes its suggested filename. The response header is tested separately.
  expect(download.suggestedFilename().normalize()).toBe(filename.normalize());
  expect(await readFile(await download.path())).toEqual(bytes);
  await download.delete();
}

it("downloads the original ZIP and nested files from a failed one-off result and Source detail", async () => {
  const { database, origin, openPage, source, failedJob } = await fixture();
  const page = await openPage(userId);
  const chapter = {
    path: "章/日本語 e\u0301+#%.tex",
    bytes: Buffer.from([0x82, 0xa0, 0x0d, 0x0a]),
  };
  const image = {
    path: "章/figure.png",
    bytes: Buffer.from([0x89, 0x50, 0x00, 0xff]),
  };
  const input = await source([tex, chapter, image], oldDeadline);
  const jobPath = failedJob(input);
  const initial = database.sources.get(input.id);
  await page.goto(origin + jobPath);
  await page
    .locator("#app-job-detail")
    .getByText("Failed", { exact: true })
    .waitFor();
  const zip = page.getByRole("link", { name: zipLabel });
  await expect
    .poll(() =>
      page.getByText("No fixed expiry while the source is in use.").isVisible(),
    )
    .toBe(true);
  await downloaded(zip, `${input.id}.zip`, input.zip);
  await downloaded(
    page.getByRole("link", { name: "Download main.tex" }),
    "main.tex",
    tex.bytes,
  );
  await page.getByRole("link", { name: "Source details" }).click();
  await page.waitForURL(origin + input.path);
  const head = await page.request.head(
    origin + input.apiPath + "/file?path=" + encodeURIComponent(chapter.path),
  );
  expect(head.status()).toBe(200);
  expect(head.headers()["content-disposition"]).toContain(
    "filename*=UTF-8''" + encodeURIComponent(chapter.path.split("/")[1] ?? ""),
  );
  for (const file of [chapter, image])
    await downloaded(
      page.getByRole("link", { name: `Download ${file.path}` }),
      file.path.split("/")[1] ?? "",
      file.bytes,
    );
  expect(database.sources.get(input.id)).toEqual(initial);
  expect(
    database.raw.prepare("SELECT COUNT(*) AS count FROM projects").get(),
  ).toEqual({ count: 0 });
  expect(
    database.raw.prepare("SELECT COUNT(*) AS count FROM jobs").get(),
  ).toEqual({ count: 1 });
});

it("shows a single file for a standalone Source and localizes its unavailable reasons", async () => {
  const { database, origin, openPage, source } = await fixture();
  const page = await openPage(userId, "ja");
  const input = await source([tex]);
  await page.goto(origin + input.path);
  await page.getByRole("heading", { name: "ソースの詳細" }).waitFor();
  await page.getByText(/^ソースファイルの有効期限は .+ です。$/).waitFor();
  await downloaded(
    page.getByRole("link", { name: "main.tex をダウンロード" }),
    "main.tex",
    tex.bytes,
  );
  const zip = page.getByRole("link", { name: "Source ZIPをダウンロード" });
  database.raw
    .prepare("UPDATE sources SET expires_at=? WHERE id=?")
    .run(oldDeadline, input.id);
  // The page still has a link from its earlier metadata read.
  await zip.click();
  await page.waitForURL(origin + input.path + "?download=failed");
  await page
    .getByText("ソースファイルの有効期限が切れました。", { exact: true })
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
    .getByText("ソースファイルは削除済み、または削除中です。", { exact: true })
    .waitFor();
  expect(await zip.count()).toBe(0);
  const ineligible = await source([tex]);
  database.raw
    .prepare("UPDATE sources SET one_off_download=0 WHERE id=?")
    .run(ineligible.id);
  await page.goto(origin + ineligible.path);
  await page
    .getByText("このソースは単発ダウンロードの対象外です。", { exact: true })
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
  await visitor
    .getByText("Could not download the source files.", { exact: true })
    .waitFor();
  expect(await visitor.getByRole("link", { name: zipLabel }).count()).toBe(0);
  const unknownPath = `/app/api/v1/sources/${newId("source")}`;
  for (const suffix of ["", "/archive", "/file?path=main.tex"]) {
    const foreign = await visitor.request.get(origin + input.apiPath + suffix);
    const missing = await visitor.request.get(origin + unknownPath + suffix);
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
