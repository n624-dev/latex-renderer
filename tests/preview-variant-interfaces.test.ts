import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiKeyService, type AccessJwtVerifier } from "@latex-renderer/auth";
import { RendererClient } from "../packages/api-client/src/index.js";
import { downloadJobArtifacts } from "../packages/client-core/src/index.js";
import {
  RendererDatabase,
  previewAdmissionPublisher,
  waitForPreview,
} from "@latex-renderer/database";
import { requestRenderPreviewPages } from "../packages/renderer-core/src/index.js";
import { TicketService } from "@latex-renderer/ticket";
import {
  jobResponseSchema,
  previewRelativePath,
  previewResolutionLimits,
  rendererRelayDownloadTargetSchema,
  type PreviewResolution,
} from "../packages/contracts/src/index.js";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { RelayReferences } from "../apps/public-mcp-gateway/src/relay-references.js";
import { legacyTestBrowserAuth } from "./helpers/browser-auth.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const jobId = `job_${"a".repeat(32)}`;
const dpi300: PreviewResolution = { mode: "dpi", value: 300 };
const files = {
  "result.pdf": Buffer.from("%PDF-1.7 fixture"),
  "previews/page-1.png": Buffer.from("default page"),
  "previews/dpi-300/page-1.png": Buffer.from("sized page"),
};
const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
const variant = {
  page: 1,
  resolution: dpi300,
  pixelWidth: 2480,
  pixelHeight: 3508,
  relativePath: "previews/dpi-300/page-1.png",
  size: files["previews/dpi-300/page-1.png"].length,
  sha256: sha256(files["previews/dpi-300/page-1.png"]),
};

describe("PNG sizes over HTTP", () => {
  it.each([
    ["Renderer", `/api/v1/jobs/${jobId}`],
    ["App", `/app/api/v1/jobs/${jobId}`],
    ["Admin", `/admin/api/v1/jobs/${jobId}`],
  ] as const)(
    "serves and lists each size separately through %s",
    async (kind, base) => {
      const f = await fixture();
      const get = f.get(kind);
      const page = `${base}/previews/page-1.png`;
      for (const url of [page, `${page}?dpi=150`])
        expect(await (await get(url)).text()).toBe("default page");
      const sized = await get(`${page}?dpi=300`);
      expect(await sized.text()).toBe("sized page");
      expect(sized.headers.get("x-artifact-sha256")).toBe(variant.sha256);
      if (kind !== "Renderer")
        expect(sized.headers.get("content-disposition")).toBe(
          'inline; filename="page-1-dpi-300.png"',
        );

      for (const query of [
        "dpi=0",
        "dpi=",
        "dpi=1.5",
        "dpi=300&dpi=300",
        "dpi=300&widthPx=100",
        "longEdgePx=8193",
        "heightPx=1e3",
      ]) {
        const rejected = await get(`${page}?${query}`);
        expect(rejected.status).toBe(400);
        expect(await rejected.json()).toMatchObject({
          error: { code: "PREVIEW_RESOLUTION_INVALID" },
        });
      }

      f.database.settings.upsert("preview_max_dpi", 200, "admin", f.now);
      f.database.settings.upsert("preview_max_pixels", 100, "admin", f.now);
      const sizes = [null, { width: 72, height: 144 }];
      f.database.raw
        .prepare(
          "UPDATE job_preview_documents SET page_sizes_json=? WHERE job_id=?",
        )
        .run(JSON.stringify(sizes), jobId);
      const job = (await (await get(base)).json()) as Record<string, unknown>;
      expect(
        job[kind === "Admin" ? "preview_limits" : "previewLimits"],
      ).toEqual({ ...previewResolutionLimits, maxDpi: 200, maxPixels: 100 });
      expect(
        job[kind === "Admin" ? "preview_page_sizes" : "previewPageSizes"],
      ).toEqual(sizes);
      const nextPage = `${base}/previews/page-2.png`;
      for (const [query, code] of [
        ["dpi=201", "PREVIEW_RESOLUTION_INVALID"],
        ["widthPx=10", "PREVIEW_PIXEL_LIMIT"],
      ] as const) {
        const rejected = await get(`${nextPage}?${query}`);
        expect(rejected.status).toBe(400);
        expect(await rejected.json()).toMatchObject({ error: { code } });
      }
      expect(
        f.database.previews.get(jobId, 2, { mode: "dpi", value: 201 }),
      ).toBeUndefined();
      expect(await (await get(`${page}?dpi=300`)).text()).toBe("sized page");
      const listed =
        job[kind === "Admin" ? "preview_variants" : "previewVariants"];
      expect(listed).toEqual([
        { ...variant, createdAt: f.now, downloadUrl: `${page}?dpi=300` },
      ]);
      if (kind === "Renderer")
        expect(
          jobResponseSchema.parse(job).previews.map((a) => a.relativePath),
        ).toEqual(["previews/page-1.png"]);
      expect(f.database.previews.get(jobId, 1, dpi300)?.status).toBe(
        "succeeded",
      );
    },
  );

  it("leaves the field out when no other size exists", async () => {
    const f = await fixture();
    f.database.raw
      .prepare("DELETE FROM artifacts WHERE relative_path LIKE 'previews/dpi%'")
      .run();
    const job: unknown = await (
      await f.get("Renderer")(`/api/v1/jobs/${jobId}`)
    ).json();
    expect(job).not.toHaveProperty("previewVariants");
  });

  it("pins the digest of the selected size", async () => {
    const f = await fixture();
    const url = `/app/api/v1/jobs/${jobId}/previews/page-1.png?dpi=300&sha256=`;
    expect((await f.get("App")(url + variant.sha256)).status).toBe(200);
    expect(
      (await f.get("App")(url + sha256(files["previews/page-1.png"]))).status,
    ).toBe(409);
  });

  function pageRequest(database: RendererDatabase) {
    const job = database.jobs.get(jobId);
    if (!job) throw new Error("Missing Job");
    return (resolution?: PreviewResolution) =>
      requestRenderPreviewPages(
        database,
        job,
        sha256(files["result.pdf"]),
        [1, 2],
        24,
        1024,
        resolution,
      );
  }

  it.each(["default", "variant"] as const)(
    "reports the first busy sample covering a newly queued %s page",
    async (kind) => {
      const { database } = await fixture();
      const resolution = kind === "variant" ? dpi300 : undefined;
      const publish = previewAdmissionPublisher(database);
      const now = Date.now();
      const at = (offset: number) => new Date(now + offset).toISOString();
      const hold = (offset: number) =>
        publish({ state: "memory_pressure", checkedAt: at(offset) });
      const wait = () =>
        waitForPreview(database, jobId, 2, {}, { resolution, timeoutMs: 1 });

      hold(-6000);
      const queuedAt = at(kind === "variant" ? -1500 : -1000);
      database.previews.request(jobId, 2, queuedAt, {}, resolution);
      // The previous reading was taken before this request entered the queue.
      hold(-2000);
      expect(
        database.settings.value<string | null>("worker_preview_busy", null),
      ).toBe(at(-6000));
      await expect(wait()).rejects.toMatchObject({
        code: "PREVIEW_PENDING",
        message: "Preview is not ready; retry shortly",
      });
      hold(-1000);
      await expect(wait()).rejects.toMatchObject({
        code: "PREVIEW_PENDING",
        message: "The rendering service is busy. New work is waiting.",
        details: { retryAfterSeconds: 2 },
      });
      hold(0);
      expect(
        database.settings.value<string | null>("worker_preview_busy", null),
      ).toBe(at(-1000));
    },
  );

  it.each(["queued", "running"] as const)(
    "keeps a %s size pending without writes after the DPI limit drops",
    async (status) => {
      const { database, now } = await fixture();
      const pages = pageRequest(database);
      pages(dpi300);
      if (status === "running")
        database.transaction(() => database.previews.claim("worker", now));
      const prior = database.previews.get(jobId, 2, dpi300);
      expect(prior?.status).toBe(status);
      database.settings.upsert("preview_max_dpi", 250, "admin", now);
      previewAdmissionPublisher(database)({
        state: "memory_pressure",
        checkedAt: new Date().toISOString(),
      });
      const writes = database.raw.prepare("SELECT total_changes()");
      const before = writes.get();
      expect(pages(dpi300).pages).toMatchObject([
        { page: 1, state: "ready", sha256: variant.sha256 },
        { page: 2, state: "pending", errorCode: null, retryable: true },
      ]);
      await expect(
        waitForPreview(
          database,
          jobId,
          2,
          {},
          {
            resolution: dpi300,
            timeoutMs: 1,
          },
        ),
      ).rejects.toMatchObject({
        code: "PREVIEW_PENDING",
        message:
          status === "queued"
            ? "The rendering service is busy. New work is waiting."
            : "Preview is not ready; retry shortly",
        status: 503,
        details: { retryAfterSeconds: 2 },
      });
      expect(database.previews.get(jobId, 2, dpi300)).toEqual(prior);
      expect(writes.get()).toEqual(before);
    },
  );

  it("reports the state and recorded pixel size of selected pages", async () => {
    const f = await fixture();
    const pages = pageRequest(f.database);
    f.database.settings.upsert("preview_max_dpi", 250, "admin", f.now);
    expect(pages(dpi300)).toMatchObject({
      pages: [
        { state: "ready" },
        { state: "unavailable", errorCode: "PREVIEW_RESOLUTION_INVALID" },
      ],
    });
    f.database.settings.delete("preview_max_dpi");
    expect(pages(dpi300)).toMatchObject({
      resolution: dpi300,
      pages: [
        {
          page: 1,
          state: "ready",
          sha256: variant.sha256,
          pixelWidth: 2480,
          pixelHeight: 3508,
          resourceUri: `latex-renderer://jobs/${jobId}/artifact/previews%2Fdpi-300%2Fpage-1.png`,
        },
        { page: 2, state: "pending" },
      ],
    });
    expect(f.database.previews.get(jobId, 2, dpi300)?.status).toBe("queued");
    expect(f.database.previews.get(jobId, 2)).toBeUndefined();
    const defaults = pages();
    expect(defaults).not.toHaveProperty("resolution");
    expect(defaults.pages[0]).toEqual({
      page: 1,
      state: "ready",
      sha256: sha256(files["previews/page-1.png"]),
      resourceUri: `latex-renderer://jobs/${jobId}/preview/1`,
      errorCode: null,
      retryable: false,
    });
  });
});

describe("PNG sizes in clients", () => {
  it("uses server settings before preparing a CLI or Local MCP size", async () => {
    const { client, output, fetcher } = await wire(true, 200);
    await expect(
      downloadJobArtifacts(client, jobId, output, {
        previewPages: [1],
        previewResolution: { dpi: 201 },
      }),
    ).rejects.toMatchObject({ code: "PREVIEW_RESOLUTION_INVALID" });
    expect(
      fetcher.mock.calls
        .map(
          ([url]) => new URL(url instanceof Request ? url.url : url).pathname,
        )
        .join(" "),
    ).not.toContain("previews/");
  });
  it("saves a size next to the default page and keeps it on later downloads", async () => {
    const { client, output } = await wire(true);
    const sized = join(output, "previews/dpi-300/page-1.png");
    const saved = await downloadJobArtifacts(client, jobId, output, {
      previewPages: [1],
      previewResolution: { dpi: 300 },
    });
    expect(saved.artifacts.previews).toEqual([
      join(output, "previews/page-1.png"),
      sized,
    ]);
    expect(await readFile(sized, "utf8")).toBe("sized page");
    await downloadJobArtifacts(client, jobId, output);
    expect(await readFile(sized, "utf8")).toBe("sized page");
    expect(await readFile(join(output, "previews/page-1.png"), "utf8")).toBe(
      "default page",
    );
  });

  it("does not accept the default page from a server without other sizes", async () => {
    const { client, output } = await wire(false);
    await expect(
      downloadJobArtifacts(client, jobId, output, {
        previewPages: [1],
        previewResolution: { dpi: 300 },
      }),
    ).rejects.toMatchObject({ code: "PREVIEW_UNSUPPORTED" });
    await expect(readFile(join(output, "result.pdf"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each([
    { previewResolution: { dpi: 300 } },
    { previewPages: [], previewResolution: { dpi: 300 } },
    { previewPages: [1], pdfOnly: true, previewResolution: { dpi: 300 } },
    { previewPages: [1], previewResolution: { dpi: 300, widthPx: 10 } },
    { previewPages: [1], previewResolution: { dpi: Number.NaN } },
  ])(
    "rejects an unusable combination before any request: %o",
    async (options) => {
      const { client, output, fetcher } = await wire(true);
      await expect(
        downloadJobArtifacts(client, jobId, output, options),
      ).rejects.toMatchObject({ code: "PREVIEW_RESOLUTION_INVALID" });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
});

describe("PNG sizes through the public relay", () => {
  it("keeps the size in the sealed reference and the download target", () => {
    const references = new RelayReferences(Buffer.alloc(32, 7));
    const authorization = {
      instanceId: `instance_${"1".repeat(32)}`,
      profileId: "profile",
      id: "authorization-a",
      clientId: "test-client",
    } as Parameters<RelayReferences["result"]>[0];
    const resourceUri = `latex-renderer://jobs/${jobId}/artifact/previews%2Fdpi-300%2Fpage-1.png`;
    const targets: unknown[] = [];
    const output = references.result(
      authorization,
      { result: { preview: { ...variant, resourceUri } } },
      (target) => {
        targets.push(target);
        return "https://example.com/file";
      },
    ) as { result: { preview: { resourceUri: string } } };
    expect(targets).toEqual([
      {
        kind: "artifact",
        jobId,
        path: variant.relativePath,
        sha256: variant.sha256,
      },
    ]);
    expect(
      references.resource(authorization, output.result.preview.resourceUri),
    ).toBe(resourceUri);
  });

  it("accepts only published preview paths", () => {
    const accepted = (path: string) =>
      rendererRelayDownloadTargetSchema.safeParse({
        kind: "artifact",
        jobId,
        path,
        sha256: variant.sha256,
      }).success;
    expect(
      accepted(previewRelativePath(100, { mode: "longEdgePx", value: 2048 })),
    ).toBe(true);
    for (const path of [
      "previews/dpi-300/page-101.png",
      "previews/dpi-150/page-1.png",
      "previews/dpi-0300/page-1.png",
      "previews/dpi-300/../page-1.png",
    ])
      expect(accepted(path)).toBe(false);
  });
});

/** A client connected to a Renderer reply which may ignore the size. */
async function wire(supported: boolean, maxDpi?: number) {
  const root = await mkdtemp(join(tmpdir(), "preview-size-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const base = `/api/v1/jobs/${jobId}`;
  const item = (
    type: string,
    relativePath: keyof typeof files,
    downloadUrl: string,
  ) => ({
    type,
    relativePath,
    size: files[relativePath].length,
    sha256: sha256(files[relativePath]),
    createdAt: "2026-08-11T00:00:00.000Z",
    downloadUrl,
  });
  const job = {
    id: jobId,
    status: "succeeded",
    sourceSize: 1,
    sourceSha256: "0".repeat(64),
    sourceId: null,
    entrypoint: "main.tex",
    outputs: ["pdf"],
    createdAt: "2026-08-11T00:00:00.000Z",
    updatedAt: "2026-08-11T00:00:00.000Z",
    errorCode: null,
    errorMessage: null,
    retentionExpiresAt: null,
    artifacts: [item("pdf", "result.pdf", `${base}/artifacts/result.pdf`)],
    previews: [
      item("preview", "previews/page-1.png", `${base}/previews/page-1.png`),
    ],
    previewPageCount: 1,
    ...(maxDpi && { previewLimits: { ...previewResolutionLimits, maxDpi } }),
  };
  let prepared = false;
  const fetcher = vi.fn((input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.startsWith("/api/v1/job-tickets/"))
      return Promise.resolve(
        Response.json({
          jobTicket: "ticket",
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        }),
      );
    if (url.pathname === base)
      return Promise.resolve(
        Response.json({
          ...job,
          ...(supported &&
            prepared && {
              previewVariants: [
                {
                  ...variant,
                  createdAt: job.createdAt,
                  downloadUrl: `${base}/previews/page-1.png?dpi=300`,
                },
              ],
            }),
        }),
      );
    const sized = supported && url.searchParams.get("dpi") === "300";
    if (url.searchParams.has("dpi")) prepared = true;
    const name = url.pathname.endsWith("result.pdf")
      ? "result.pdf"
      : sized
        ? "previews/dpi-300/page-1.png"
        : "previews/page-1.png";
    return Promise.resolve(
      new Response(files[name], {
        headers: { "Content-Length": String(files[name].length) },
      }),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  return {
    client: new RendererClient("https://latex.example.com", "fixture-key"),
    output: join(root, "output"),
    fetcher,
  };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "preview-size-"));
  const database = new RendererDatabase(":memory:");
  cleanups.push(async () => {
    database.close();
    await rm(root, { recursive: true, force: true });
  });
  database.migrate();
  const now = new Date().toISOString();
  database.raw.exec(`
    INSERT INTO users(id,access_subject,email,display_name,role,status,security_version,created_by,created_at,updated_at)
      VALUES ('user_owner','subject','owner@example.test','Owner','owner','active',1,'test','${now}','${now}');
    INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at)
      VALUES ('sa_web','user_owner','Web','generic','active',1,'${now}','${now}');
    INSERT INTO api_keys(id,service_account_id,name,prefix,secret_hash,pepper_id,scopes_json,created_at,created_by)
      VALUES ('key_web','sa_web','Browser','lrk_public','hash','v1','["render:create"]','${now}','test');
    INSERT INTO jobs(id,user_id,service_account_id,api_key_id,status,renderer_version,source_size,source_sha256,created_at,updated_at,completed_at)
      VALUES ('${jobId}','user_owner','sa_web','key_web','succeeded','test',1,'${"0".repeat(64)}','${now}','${now}','${now}');
  `);
  for (const [relativePath, bytes] of Object.entries(files)) {
    const path = join(root, "jobs", jobId, "output", relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    database.artifacts.insert({
      id: `artifact_${sha256(Buffer.from(relativePath)).slice(0, 32)}`,
      job_id: jobId,
      type: relativePath.endsWith(".pdf") ? "pdf" : "preview",
      relative_path: relativePath,
      size: bytes.length,
      sha256: sha256(bytes),
      created_at: now,
    });
  }
  const pdf = database.artifacts.getDownloadable(jobId, "result.pdf");
  if (!pdf) throw new Error("Missing fixture PDF");
  database.previews.register({
    job_id: jobId,
    pdf_artifact_id: pdf.id,
    pdf_sha256: pdf.sha256,
    page_count: 2,
    runtime_image: "test-runtime",
    created_at: now,
  });
  database.raw
    .prepare(
      `INSERT INTO job_preview_variants(job_id,page,resolution_mode,resolution_value,status,pixel_width,pixel_height,created_at,updated_at)
       VALUES (?,1,'dpi',300,'succeeded',2480,3508,?,?)`,
    )
    .run(jobId, now, now);
  const tickets = new TicketService(
    database,
    "latex-renderer",
    "latex-render",
    { kid: "v1", secret: Buffer.alloc(32, 9) },
    [],
  );
  const access = {
    verify: () =>
      Promise.resolve({ subject: "subject", payload: { sub: "subject" } }),
  } as unknown as AccessJwtVerifier;
  const admin = createAdminApp({
    database,
    apiKeys: new ApiKeyService(
      database,
      new Map([["v1", Buffer.alloc(32, 1)]]),
      "v1",
    ),
    browserAuth: legacyTestBrowserAuth(database, access),
    deploymentMode: "cloudflare",
    publicOrigin: "https://latex.example.com",
    allowedOrigins: new Set(),
    writeEnabled: true,
    storageRoot: root,
    environmentRoot: join(root, "environment"),
    rendererVersion: "test",
    maxOutputBytes: 1,
    maxQueueLength: 20,
    maxUserStorageBytes: 1_000_000,
    minFreeStorageBytes: 1,
    activeTicketKid: "v1",
    verificationTicketKids: [],
    artifactRetentionHours: 24,
    renderTickets: { tickets, rendererPublicUrl: "https://latex.example.com" },
  });
  const renderer = createRendererApp({
    database,
    tickets,
    storageRoot: root,
    minFreeStorageBytes: 1,
    maxUploadBytes: 1_000_000,
    artifactRetentionHours: 24,
  });
  const ticket = await tickets.issueJob(
    {
      jobId,
      userId: "user_owner",
      serviceAccountId: "sa_web",
      apiKeyId: "key_web",
      userSecurityVersion: 1,
      serviceAccountSecurityVersion: 1,
    },
    "render:create",
  );
  return {
    database,
    now,
    get: (kind: "Renderer" | "App" | "Admin") => async (path: string) =>
      kind === "Renderer"
        ? renderer.request(path, {
            headers: { Authorization: `Bearer ${ticket}` },
          })
        : admin.request(path, {
            headers: { "Cf-Access-Jwt-Assertion": "test" },
          }),
  };
}
