import {
  canSaveAllPdfs,
  conversionSelection,
  downloadPdfs,
  maxBulkDownloadBytes,
} from "../apps/admin-web/src/browser/app/batch-actions.js";
import { mutateConversion } from "../apps/admin-web/src/browser/app/job-actions.js";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import yazl from "yazl";
import {
  cancelRenderJob,
  createAdminRenderTicket,
  createAdminSourceRef,
  fetchAdminRenderTargets,
  fetchRenderJob,
  parseRenderTicket,
  uploadRenderZip,
} from "../apps/admin-web/src/browser/admin-render/api.js";
import { withAdminJobTicket } from "../apps/admin-web/src/browser/admin-render/job-ticket.js";
import { runBoundedBatch } from "../apps/admin-web/src/browser/render/batch.js";
import { sha256Hex } from "../apps/admin-web/src/browser/render/bytes.js";
import { readSourceLimits } from "../apps/admin-web/src/browser/render/capabilities.js";
import { RenderDiagnostic } from "../apps/admin-web/src/browser/render/diagnostics.js";
import {
  type BrowserJobStatus,
  finishedPdf,
  parseJobArtifact,
  parseJobStatus,
} from "../apps/admin-web/src/browser/render/job-status.js";
import type { RenderFetch } from "../apps/admin-web/src/browser/render/responses.js";
import {
  inspectZip,
  inspectZipCandidates,
} from "../apps/admin-web/src/browser/render/zip-inspection.js";
import {
  zipSingleTex,
  zipSourceFiles,
} from "../apps/admin-web/src/browser/render/zip-writer.js";
import { appRenderPage } from "../apps/admin-web/src/templates-app.js";
import { displayLocales } from "../packages/shared/src/locale.js";
import { SOURCE_FILE_EXTENSIONS } from "../packages/shared/src/resource-limits.js";
import {
  appBrowserConfig,
  localizedAppScript,
} from "../apps/admin-web/src/assets/localized-app-script.js";
import { installApp } from "../apps/admin-web/src/browser/app.js";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";
import {
  loweredSourceLimits,
  raisedSourceLimits,
  sourceLimitZip,
} from "./helpers/source-limit-files.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("admin batch bearer renewal", () => {
  it("uses a newly authenticated session's CSRF token without resubmitting a Job", async () => {
    const access = {
      jobId: `job_${"a".repeat(32)}`,
      jobTicket: "old",
      expiresAt: "2000-01-01T00:00:00Z",
    };
    const used: string[] = [];
    const renewed = vi.fn();
    const fetcher: RenderFetch = (url, init) => {
      const address =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (address.endsWith("/auth/session"))
        return Promise.resolve(Response.json({ csrfToken: "new-csrf" }));
      const csrf = new Headers(init?.headers).get("X-CSRF-Token");
      if (csrf === null) throw new Error("Missing fixture CSRF header");
      used.push(csrf);
      return Promise.resolve(
        csrf === "new-csrf"
          ? Response.json({
              jobId: access.jobId,
              jobTicket: "new",
              expiresAt: "2099-01-01T00:00:00Z",
            })
          : Response.json(
              { error: { code: "CSRF_TOKEN_REQUIRED" } },
              { status: 403 },
            ),
      );
    };
    await withAdminJobTicket(
      fetcher,
      "https://renderer.invalid",
      "old-csrf",
      access,
      (ticket) => {
        expect(ticket).toBe("new");
        return Promise.resolve();
      },
      renewed,
    );
    expect(used).toEqual(["old-csrf", "new-csrf"]);
    expect(renewed).toHaveBeenCalledExactlyOnceWith("new-csrf");
  });
  it.each([1799, 1800, 1801])(
    "renews at the server expiry boundary (%s seconds)",
    async (elapsed) => {
      const base = Date.parse("2026-10-22T00:00:00.000Z");
      vi.spyOn(Date, "now").mockReturnValue(base + elapsed * 1000);
      const access = {
        jobId: `job_${"a".repeat(32)}`,
        jobTicket: "old",
        expiresAt: new Date(base + 1800_000).toISOString(),
      };
      const fetcher = vi.fn<RenderFetch>().mockImplementation(() =>
        Promise.resolve(
          Response.json({
            jobId: access.jobId,
            jobTicket: "new",
            expiresAt: new Date(base + 3600_000).toISOString(),
          }),
        ),
      );
      const used: string[] = [];
      await withAdminJobTicket(
        fetcher,
        "https://renderer.invalid",
        "csrf",
        access,
        (ticket) => {
          used.push(ticket);
          return Promise.resolve();
        },
      );
      expect(used).toEqual([elapsed < 1800 ? "old" : "new"]);
      expect(fetcher).toHaveBeenCalledTimes(elapsed < 1800 ? 0 : 1);
    },
  );
  it("shares one renewal for polling, PDF/ZIP fetch and cancel, and bounds 401 retries", async () => {
    const access = { jobId: `job_${"a".repeat(32)}`, jobTicket: "old" };
    const fetcher = vi.fn<RenderFetch>().mockResolvedValue(
      Response.json({
        jobId: access.jobId,
        jobTicket: "new",
        expiresAt: "2099-01-01T00:00:00Z",
      }),
    );
    const attempts: string[] = [];
    await Promise.all(
      Array.from({ length: 4 }, () =>
        withAdminJobTicket(
          fetcher,
          "https://renderer.invalid",
          "csrf",
          access,
          (ticket) => {
            attempts.push(ticket);
            if (ticket === "old")
              return Promise.reject(
                Object.assign(new Error("expired"), { status: 401 }),
              );
            return Promise.resolve();
          },
        ),
      ),
    );
    expect(fetcher).toHaveBeenCalledOnce();
    expect(attempts.filter((ticket) => ticket === "new")).toHaveLength(4);
    const failures = vi
      .fn<(ticket: string) => Promise<void>>()
      .mockRejectedValue(
        Object.assign(new Error("still unauthorized"), { status: 401 }),
      );
    const second = vi.fn<RenderFetch>().mockResolvedValue(
      Response.json({
        jobId: access.jobId,
        jobTicket: "renewed-again",
        expiresAt: "2099-01-01T00:00:00Z",
      }),
    );
    await expect(
      withAdminJobTicket(
        second,
        "https://renderer.invalid",
        "csrf",
        access,
        failures,
      ),
    ).rejects.toThrow("still unauthorized");
    expect(failures).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledOnce();
  });
  it("lets the first poll leave a shared renewal without interrupting cancellation", async () => {
    const access = {
      jobId: `job_${"b".repeat(32)}`,
      jobTicket: "old",
      expiresAt: "2000-01-01T00:00:00Z",
    };
    let release!: (response: Response) => void;
    const fetcher = vi.fn<RenderFetch>().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const poll = new AbortController();
    const read = vi.fn((ticket: string) => Promise.resolve(ticket));
    const waiting = withAdminJobTicket(
      fetcher,
      ORIGIN,
      "csrf",
      access,
      read,
      undefined,
      undefined,
      poll.signal,
    );
    const cancel = withAdminJobTicket(
      fetcher,
      ORIGIN,
      "csrf",
      access,
      (ticket) => Promise.resolve(ticket),
    );
    poll.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    expect(read).not.toHaveBeenCalled();
    release(
      Response.json({
        jobId: access.jobId,
        jobTicket: "new",
        expiresAt: "2099-01-01T00:00:00Z",
      }),
    );
    await expect(cancel).resolves.toBe("new");
    expect(fetcher).toHaveBeenCalledOnce();
    expect(access).not.toHaveProperty("renewal");
  });
  it.each([401, 403, 410])(
    "does not bypass an unavailable admin session or retained artifact boundary (HTTP %s)",
    async (status) => {
      const access = {
        jobId: `job_${"a".repeat(32)}`,
        jobTicket: "old",
        expiresAt: "2000-01-01T00:00:00Z",
      };
      const fetcher = vi
        .fn<RenderFetch>()
        .mockResolvedValue(
          Response.json(
            { error: { code: "UNAVAILABLE", message: "Unavailable" } },
            { status },
          ),
        );
      const operation = vi
        .fn<(ticket: string) => Promise<void>>()
        .mockResolvedValue();
      await expect(
        withAdminJobTicket(
          fetcher,
          "https://renderer.invalid",
          "csrf",
          access,
          operation,
        ),
      ).rejects.toMatchObject({ status });
      expect(operation).not.toHaveBeenCalled();
      expect(access.jobTicket).toBe("old");
    },
  );
});

it.each([
  ["succeeded", undefined, true],
  ["failed", "succeeded", true],
  ["failed", "failed", false],
  ["running", "succeeded", false],
] as const)(
  "offers the PDF of a %s Job with PDF stage %s: %s",
  (status, pdf, offered) => {
    const artifact = { relativePath: "result.pdf" };
    const job = {
      status,
      artifacts: [artifact],
      ...(pdf && {
        stages: { pdf: { status: pdf }, svg: { status: "failed" } },
      }),
    } as unknown as BrowserJobStatus;
    expect(finishedPdf(job)).toBe(offered ? artifact : undefined);
  },
);

describe("Web render ZIP preflight", () => {
  it.each([
    ["lowered", loweredSourceLimits, "zipSize"],
    ["raised", raisedSourceLimits, undefined],
    ["omitted", undefined, "fileCount"],
    [
      "incomplete",
      { maxUploadBytes: raisedSourceLimits.maxUploadBytes },
      "fileCount",
    ],
  ] as const)(
    "uses %s Source limits from Web responses",
    async (_scenario, value, error) => {
      const archive = sourceLimitZip(raisedSourceLimits.maxFileCount);
      const fetcher = vi
        .fn<RenderFetch>()
        .mockResolvedValue(Response.json({ items: [], sourceLimits: value }));
      const admin = await fetchAdminRenderTargets(fetcher, ORIGIN);
      expect(fetcher).toHaveBeenCalledWith(
        new URL("/admin/api/v1/jobs/render-targets", ORIGIN),
        expect.objectContaining({ cache: "no-store" }),
      );
      // App Web applies the same reader to sourceLimits from /app/api/v1/me.
      expect(readSourceLimits(value)).toEqual(admin.sourceLimits);
      const { maxFileCount } = admin.sourceLimits;
      expect(
        inspectZipCandidates(sourceLimitZip(maxFileCount), admin.sourceLimits),
      ).toMatchObject({ files: maxFileCount });
      if (error)
        expect(() => inspectZipCandidates(archive, admin.sourceLimits)).toThrow(
          expect.objectContaining({ code: error }),
        );
      else
        expect(inspectZipCandidates(archive, admin.sourceLimits)).toMatchObject(
          { files: raisedSourceLimits.maxFileCount },
        );
    },
  );

  it("validates per-output state and accepts only the three canonical SVG diagnostic paths", () => {
    const jobId = `job_${"a".repeat(32)}`,
      value = {
        id: jobId,
        status: "failed",
        errorCode: "SVG_GENERATION_FAILED",
        errorMessage: null,
        retentionExpiresAt: null,
        artifacts: [],
        previews: [],
        stages: {
          pdf: {
            status: "succeeded",
            sha256: "b".repeat(64),
            completedAt: "2026-10-19T00:00:00.000Z",
            errorCode: null,
            errorMessage: null,
          },
          svg: {
            status: "failed",
            attempt: 1,
            completedAt: "2026-10-19T00:00:01.000Z",
            errorCode: "SVG_GENERATION_FAILED",
            errorMessage: null,
          },
        },
      };
    expect(parseJobStatus(value, jobId).stages).toEqual(value.stages);
    for (const [type, path] of [
      ["log", "svg/compile.log"],
      ["errors", "svg/errors.json"],
      ["dependencies", "svg/dependencies.json"],
    ]) {
      const a = {
        type,
        relativePath: path,
        size: 1,
        sha256: "c".repeat(64),
        createdAt: "2026-10-19T00:00:01.000Z",
        downloadUrl: `/api/v1/jobs/${jobId}/artifacts/${path}`,
      };
      expect(parseJobArtifact(a, jobId, false)).toEqual(a);
      expect(() =>
        parseJobArtifact(
          { ...a, relativePath: "svg/../compile.log" },
          jobId,
          false,
        ),
      ).toThrow();
      expect(() =>
        parseJobArtifact({ ...a, type: "pdf" }, jobId, false),
      ).toThrow();
    }
    for (const stages of [
      null,
      [],
      { ...value.stages, svg: { ...value.stages.svg, attempt: 9 } },
      { ...value.stages, pdf: { ...value.stages.pdf, sha256: "invalid" } },
    ])
      expect(() => parseJobStatus({ ...value, stages }, jobId)).toThrow();
  });
  it("accepts only canonical nested SVG artifact paths", () => {
    const jobId = `job_${"a".repeat(32)}`,
      value = {
        type: "svg",
        relativePath: "svg/objects/math-000001.svg",
        size: 12,
        sha256: "b".repeat(64),
        createdAt: "2026-08-18T00:00:00.000Z",
        downloadUrl: `/api/v1/jobs/${jobId}/artifacts/svg/objects/math-000001.svg`,
      };
    expect(parseJobArtifact(value, jobId, false)).toMatchObject(value);
    expect(() =>
      parseJobArtifact(
        {
          ...value,
          relativePath: "svg/objects/../result.pdf",
          downloadUrl: `/api/v1/jobs/${jobId}/artifacts/svg/objects/../result.pdf`,
        },
        jobId,
        false,
      ),
    ).toThrow(RenderDiagnostic);
  });

  it("detects a root main.tex and counts files", async () => {
    const bytes = await zip([
      ["main.tex", "\\documentclass{article}"],
      ["images/example.png", "image"],
    ]);

    expect(inspectZip(bytes)).toEqual({ entries: 2, files: 2, mainTex: true });
  });

  it("uses configured ZIP limits for UTF-8 entries and preflights the exact size", () => {
    const files = [
      { name: "main.tex", bytes: new TextEncoder().encode("本文") },
      ...Array.from({ length: 501 }, (_, index) => ({
        name: `章/${index}.tex`,
        bytes: new Uint8Array(0),
      })),
    ];
    const archive = zipSourceFiles(files, files.length);
    const size = archive.length;
    expect(() =>
      zipSourceFiles(files, files.length, {
        maxBytes: size - 1,
        error: () => new Error("archive limit"),
      }),
    ).toThrow("archive limit");
    const limits = readSourceLimits({
      maxUploadBytes: size,
      maxExtractedBytes: size,
      maxFileCount: files.length,
      maxZipEntries: files.length,
    });
    expect(inspectZipCandidates(archive, limits)).toMatchObject({
      files: 502,
      entries: 502,
    });
    expect(() =>
      inspectZipCandidates(archive, { ...limits, maxUploadBytes: size - 1 }),
    ).toThrow(
      expect.objectContaining({ code: "zipSize", values: { limit: size - 1 } }),
    );
    expect(() =>
      inspectZipCandidates(archive, { ...limits, maxFileCount: 501 }),
    ).toThrow(
      expect.objectContaining({ code: "fileCount", values: { limit: 501 } }),
    );
    expect(() =>
      inspectZipCandidates(archive, { ...limits, maxZipEntries: 501 }),
    ).toThrow(
      expect.objectContaining({ code: "zipEntries", values: { limit: 501 } }),
    );
    expect(() =>
      inspectZipCandidates(archive, { ...limits, maxExtractedBytes: 5 }),
    ).toThrow(
      expect.objectContaining({
        code: "zipExpandedSize",
        values: { limit: 5 },
      }),
    );
    expect(readSourceLimits(undefined).maxFileCount).toBe(500);
  });

  it.each(["reports/cafe\u0301.tex", "reports/caf\u00e9.tex"])(
    "preserves ZIP entrypoint spelling: %s",
    async (name) => {
      const archive = await zip([[name, "entrypoint"]]);
      expect(inspectZipCandidates(archive).texFiles).toEqual([name]);
    },
  );

  it("rejects an archive without a root main.tex", async () => {
    const bytes = await zip([["project/main.tex", "nested"]]);

    expect(() => inspectZip(bytes)).toThrow(
      expect.objectContaining({ code: "zipRootMain" }),
    );
  });

  it("finds selectable TeX entrypoints and creates a main.tex ZIP from one TeX file", async () => {
    const source = await zip([
      ["chapters/a.tex", "a"],
      ["chapters/b.tex", "b"],
    ]);
    expect(inspectZipCandidates(source)).toMatchObject({
      texFiles: ["chapters/a.tex", "chapters/b.tex"],
      hasMainTex: false,
    });
    expect(inspectZip(zipSingleTex(new TextEncoder().encode("hello")))).toEqual(
      { entries: 1, files: 1, mainTex: true },
    );
  });

  it("creates a safe multi-file project ZIP while preserving paths", () => {
    const archive = zipSourceFiles([
      { name: "main.tex", bytes: new TextEncoder().encode("main") },
      { name: "images/graph.png", bytes: new TextEncoder().encode("png") },
      { name: "references.bib", bytes: new TextEncoder().encode("bib") },
    ]);
    expect(inspectZipCandidates(archive)).toMatchObject({
      files: 3,
      texFiles: ["main.tex"],
      hasMainTex: true,
    });
  });

  it("computes the standard SHA-256 digest", async () => {
    const bytes = new TextEncoder().encode("prefixabcsuffix").subarray(6, 9);
    const shared = new Uint8Array(new SharedArrayBuffer(bytes.byteLength));
    shared.set(bytes);
    for (const input of [bytes, shared])
      await expect(sha256Hex(input)).resolves.toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      );
  });

  it.each([1, 2, 3])(
    "does not silently resubmit siblings of %i selected unconfirmed retries",
    (count) => {
      const finished = { selected: true };
      const pending = Array.from({ length: count }, () => ({ selected: true }));
      const tasks = [finished, ...pending];
      const retained = (task: typeof finished) => pending.includes(task);
      for (const task of pending) {
        expect(conversionSelection(tasks, retained)).toEqual([]);
        task.selected = false;
      }
      expect(conversionSelection(tasks, retained)).toEqual([finished]);
      expect(conversionSelection(tasks, retained)[0]).toBe(finished);
    },
  );

  it("runs at most three browser batch items concurrently", async () => {
    let active = 0,
      maximum = 0,
      completed = 0;
    await runBoundedBatch(
      Array.from({ length: 12 }, (_, index) => index),
      3,
      async () => {
        active += 1;
        maximum = Math.max(maximum, active);
        // All workers can enter before the first continuation runs.
        await Promise.resolve();
        active -= 1;
        completed += 1;
      },
    );
    expect(maximum).toBe(3);
    expect(completed).toBe(12);
  });

  it("keeps other slots working while interrupted Jobs hold theirs", async () => {
    const started: number[] = [];
    await runBoundedBatch(
      [1, 2, 3, 4, 5, 6],
      3,
      (item) => {
        started.push(item);
        return Promise.resolve();
      },
      (item) => item === 2 || item === 4,
    );
    expect(started).toEqual([1, 2, 3, 4, 5]);
  });

  it("refuses a combined PDF payload above 512 MiB before fetching artifacts", async () => {
    expect(maxBulkDownloadBytes).toBe(512 * 1024 * 1024);
    const read = vi.fn(() => Promise.resolve(new Blob()));
    const entries = [maxBulkDownloadBytes, 1].map((size, index) => ({
      label: String(index),
      job: {
        id: JOB_ID,
        status: "succeeded" as const,
        errorCode: null,
        errorMessage: null,
        retentionExpiresAt: null,
        previews: [],
        artifacts: [
          {
            type: "pdf",
            relativePath: "result.pdf",
            downloadUrl: "/result.pdf",
            sha256: "a".repeat(64),
            createdAt: "2026-01-01T00:00:00Z",
            size,
          },
        ],
      },
    }));
    expect(canSaveAllPdfs(entries)).toBe(false);
    const small = entries.map((entry) => ({
      ...entry,
      job: {
        ...entry.job,
        artifacts: entry.job.artifacts.map((file) => ({ ...file, size: 1 })),
      },
    }));
    expect(canSaveAllPdfs(small)).toBe(true);
    expect(
      canSaveAllPdfs(
        small.map((entry) => ({
          ...entry,
          job: { ...entry.job, artifacts: [] },
        })),
      ),
    ).toBe(false);
    await expect(downloadPdfs(entries, read)).rejects.toMatchObject({
      code: "totalSize",
    });
    expect(read).not.toHaveBeenCalled();
  });
  it("ships a self-contained script without credential persistence", () => {
    const renderScript = readFileSync(
      new URL(
        "../apps/admin-web/dist/browser-assets/app-render.js",
        import.meta.url,
      ),
      "utf8",
    );
    expect(() => new Script(renderScript)).not.toThrow();
    expect(renderScript).toContain("latex-renderer:preflight-ready");
    expect(renderScript).not.toContain("localStorage");
    expect(renderScript).not.toContain("sessionStorage");
    expect(renderScript).not.toContain("indexedDB");
    expect(renderScript).not.toContain("console.log");
  });

  it("serves a self-contained localized App script", () => {
    for (const locale of ["ja", "en", "zh-CN"] as const) {
      const script = localizedAppScript(locale);
      expect(() => new Script(script)).not.toThrow();
      expect(script).toContain("rendererAppController.installApp");
    }
  });

  it.each([
    {
      status: "queued",
      canRetry: false,
      action: "cancel",
      method: "POST",
      suffix: "/cancel",
    },
    {
      status: "failed",
      canRetry: true,
      action: "retry",
      method: "POST",
      suffix: "/retry",
    },
    {
      status: "succeeded",
      canRetry: true,
      action: "delete",
      method: "DELETE",
      suffix: "",
    },
  ] as const)(
    "sends the owner $action request for a $status Job with CSRF",
    async ({ action, method, suffix }) => {
      const admin = { hidden: false };
      const assign = vi.fn();
      const detailPath = `/app/jobs/${JOB_ID}/`;
      const endpoint = `/app/api/v1/jobs/${JOB_ID}`;
      const retryId = `job_${"b".repeat(32)}`;
      vi.stubGlobal("document", {
        documentElement: { lang: "en" },
        body: { dataset: { appPage: "none" } },
        querySelector: (selector: string) =>
          selector === "#admin-link" ? admin : null,
        querySelectorAll: () => [],
      });
      vi.stubGlobal("location", {
        href: ORIGIN + detailPath,
        pathname: detailPath,
        assign,
      });
      vi.stubGlobal("window", { confirm: () => true });
      const access = {
        jobId: JOB_ID,
        jobTicket: "fixture-ticket",
        expiresAt: "2099-01-01T00:00:00Z",
      };
      const mutations: Array<{
        path: string;
        method: string;
        headers: Headers;
      }> = [];
      const fetcher: Parameters<typeof installApp>[1] = (input, init) => {
        const path = inputUrl(input);
        if (path === "/auth/session")
          return Promise.resolve(Response.json({ csrfToken: "fixture-csrf" }));
        if (path === "/app/api/v1/me")
          return Promise.resolve(
            Response.json({ role: "user", isAdmin: false }),
          );
        if (!init?.method)
          throw new Error(`Unexpected fixture request ${path}`);
        mutations.push({ path, method: init.method, headers: headers(init) });
        return Promise.resolve(
          action === "retry"
            ? Response.json(
                { ...access, jobId: retryId, retryOfJobId: JOB_ID },
                { status: 202 },
              )
            : new Response(null, { status: 204 }),
        );
      };
      const config = appBrowserConfig("en");
      await installApp(config, fetcher);
      expect(admin.hidden).toBe(true);
      await mutateConversion(fetcher, JOB_ID, action, crypto.randomUUID());
      if (action === "retry")
        expect(assign).toHaveBeenCalledExactlyOnceWith(
          "/app/jobs/" + retryId + "/",
        );
      expect(mutations).toHaveLength(1);
      expect(mutations[0]).toMatchObject({ path: endpoint + suffix, method });
      expect(mutations[0]?.headers.get("X-CSRF-Token")).toBe("fixture-csrf");
      if (action === "retry")
        expect(mutations[0]?.headers.get("Idempotency-Key")).toBeTruthy();
    },
  );

  it.each(displayLocales)(
    "supplies distinct receipt and retry controls in %s",
    (locale) => {
      const { batch: labels, messages } = appBrowserConfig(locale);
      expect(adminCatalog(locale).moreActions).toBe(messages.more);
      if (locale === "en") {
        expect(messages.more).toBe("More");
        expect(adminCatalog(locale).other).toBe("Other");
        expect(labels.saveAllPdfs).toBe("Save all PDFs");
        expect(labels.downloadAllSuccessfulPdfs).toBe(labels.saveAllPdfs);
      }
      expect(appRenderPage(locale)).toContain(
        `<span class="short-history">${messages.history}</span>`,
      );
      expect(labels.pdfSaveScope.trim()).not.toBe("");
      expect(labels.pdfSaveScope).not.toBe(labels.saveAllPdfs);
      expect(labels.checkRetryAgain.trim()).not.toBe("");
      expect(labels.checkRetryAgain).not.toBe(labels.retryFailedJobsOnly);
      expect(labels.progressUnconfirmed.trim()).not.toBe("");
      expect(labels.retryUnconfirmed).toContain("{documents}");
      expect(labels.retryUnconfirmed).not.toContain("{action}");
      expect(labels.namedProjectDestination).toContain("{project}");
      expect(labels.namedProjectDestination).toContain("{name}");
    },
  );

  it("renders an accessible batch workflow without operator details", () => {
    const page = appRenderPage();

    expect(page).toContain('type="file"');
    expect(page).toContain(
      `accept=".zip,${SOURCE_FILE_EXTENSIONS.join(",")},application/zip"`,
    );
    expect(page).toContain("webkitdirectory");
    expect(page).toContain("multiple");
    expect(page).toContain('role="status"');
    expect(page).toContain('role="alert"');
    for (const id of [
      "render-target",
      "render-now",
      "render-api-key",
      "cancel-all-render",
      "render-items",
      "render-batch-summary",
      "download-successful-render",
      "pdf-save-scope",
      "retry-failed-render",
      "create-source-ref",
    ])
      expect(page).not.toContain(`id="${id}"`);
    const script = localizedAppScript("ja", "render");
    expect(script).not.toContain("render-now");
    for (const id of [
      "render-target",
      "cancel-all-render",
      "render-items",
      "render-batch-summary",
      "download-successful-render",
      "pdf-save-scope",
      "retry-failed-render",
      "create-source-ref",
    ])
      expect(script).toContain(id);
    expect(page).not.toContain("ZIP validator");
    expect(page).not.toContain("Gateway Worker");
    expect(page).not.toContain("sandbox");
    expect(page).not.toContain("quota");
    expect(page).toContain('src="/app/assets/app.js?locale=ja&amp;page=render');
  });

  it("creates an owner-scoped Remote MCP source reference with the admin session", async () => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [],
      fetcher: RenderFetch = (input, init) => {
        requests.push({ url: inputUrl(input), init });
        return Promise.resolve(
          Response.json({
            sourceRef: `source_ref_${"a".repeat(32)}`,
            expiresAt: "2026-08-11T10:15:00.000Z",
          }),
        );
      };
    await expect(
      createAdminSourceRef(
        fetcher,
        ORIGIN,
        "key_1",
        `source_${"b".repeat(32)}`,
        "csrf-test-token",
      ),
    ).resolves.toMatchObject({ sourceRef: `source_ref_${"a".repeat(32)}` });
    expect(requests[0]?.url).toBe(`${ORIGIN}/admin/api/v1/jobs/source-refs`);
    expect(requests[0]?.init?.credentials).toBe("same-origin");
    expect(headers(requests[0]?.init).get("X-CSRF-Token")).toBe(
      "csrf-test-token",
    );
  });

  it("rejects a ticket that would send the upload token off-origin", () => {
    let caught: unknown;
    try {
      parseRenderTicket(
        ticketValue(
          "https://attacker.example/api/v1/jobs/job_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/source",
        ),
        "https://latex.example.com",
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RenderDiagnostic);
    expect(caught).toMatchObject({ code: "UNEXPECTED_ENDPOINT" });
  });

  it("uses the admin session for ticket creation and uploads with a short ticket", async () => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetcher: RenderFetch = (input, init) => {
      const url = inputUrl(input);
      requests.push({ url, init });
      if (url.endsWith("/render-targets"))
        return Promise.resolve(
          Response.json({
            items: [
              {
                apiKeyId: "key_1",
                apiKeyName: "web",
                serviceAccountId: "sa_1",
                serviceAccountName: "browser",
                userId: "user_1",
                userLabel: "owner@example.com",
              },
            ],
          }),
        );
      if (url.endsWith("/render-tickets"))
        return Promise.resolve(
          Response.json(ticketValue(UPLOAD_URL), { status: 201 }),
        );
      return Promise.resolve(new Response(null, { status: 204 }));
    };

    const { items: targets } = await fetchAdminRenderTargets(fetcher, ORIGIN);
    const target = targets[0];
    expect(target).toBeDefined();
    if (target === undefined) throw new Error("Render target is missing");
    const ticket = await createAdminRenderTicket(
      fetcher,
      ORIGIN,
      target.apiKeyId,
      3,
      "a".repeat(64),
      "web-1234567890123456",
      "csrf-test-token",
      ["pdf", "svg"],
    );
    await uploadRenderZip(
      fetcher,
      ticket,
      new File(["zip"], "project.zip", { type: "application/zip" }),
    );

    expect(requests.map(({ url }) => url)).toEqual([
      `${ORIGIN}/admin/api/v1/jobs/render-targets`,
      `${ORIGIN}/admin/api/v1/jobs/render-tickets`,
      UPLOAD_URL,
    ]);
    const renderRequest = requests[1];
    if (
      renderRequest === undefined ||
      typeof renderRequest.init?.body !== "string"
    )
      throw new Error("Expected a JSON render request");
    expect(headers(renderRequest.init).get("Authorization")).toBeNull();
    expect(headers(renderRequest.init).get("X-CSRF-Token")).toBe(
      "csrf-test-token",
    );
    expect(renderRequest.init.credentials).toBe("same-origin");
    expect(JSON.parse(renderRequest.init.body)).toMatchObject({
      outputs: ["pdf", "svg"],
    });
    expect(headers(requests[2]?.init).get("Authorization")).toBe(
      "Bearer upload-token-1234567890",
    );
    expect(headers(requests[2]?.init).get("Content-Type")).toBe(
      "application/zip",
    );
    expect(headers(requests[2]?.init).get("Idempotency-Key")).toBeNull();
  });

  it("polls and cancels with only the short-lived job ticket", async () => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetcher: RenderFetch = (input, init) => {
      requests.push({
        url: inputUrl(input),
        init,
      });
      if (init?.method === "POST")
        return Promise.resolve(
          Response.json({ accepted: true }, { status: 202 }),
        );
      return Promise.resolve(
        Response.json({
          id: JOB_ID,
          status: "queued",
          errorCode: null,
          errorMessage: null,
          retentionExpiresAt: null,
          artifacts: [],
          previews: [],
        }),
      );
    };

    await expect(
      fetchRenderJob(fetcher, ORIGIN, JOB_ID, "job-token-1234567890"),
    ).resolves.toMatchObject({ status: "queued" });
    await cancelRenderJob(fetcher, ORIGIN, JOB_ID, "job-token-1234567890");

    expect(
      requests[0]?.url.startsWith(`${ORIGIN}/api/v1/jobs/${JOB_ID}?fresh=`),
    ).toBe(true);
    expect(requests[0]?.init?.cache).toBe("no-store");
    expect(headers(requests[0]?.init).get("Authorization")).toBe(
      "Bearer job-token-1234567890",
    );
    expect(requests[1]?.url).toBe(`${ORIGIN}/api/v1/jobs/${JOB_ID}/cancel`);
    expect(requests[1]?.init?.method).toBe("POST");
    expect(headers(requests[1]?.init).get("Authorization")).toBe(
      "Bearer job-token-1234567890",
    );
  });
});

const ORIGIN = "https://latex.example.com";
const JOB_ID = "job_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const UPLOAD_URL = `${ORIGIN}/api/v1/jobs/${JOB_ID}/source`;

function ticketValue(uploadUrl: string): Record<string, string> {
  return {
    jobId: JOB_ID,
    uploadTicket: "upload-token-1234567890",
    jobTicket: "job-token-1234567890",
    uploadUrl,
    expiresAt: "2026-08-11T10:00:00.000Z",
  };
}

function headers(init: RequestInit | undefined): Headers {
  return new Headers(init?.headers);
}

function inputUrl(input: RequestInfo | URL): string {
  if (input instanceof URL) return input.toString();
  if (typeof input === "string") return input;
  return input.url;
}

function zip(
  entries: ReadonlyArray<readonly [name: string, value: string]>,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const archive = new yazl.ZipFile();
    const chunks: Buffer[] = [];
    archive.outputStream.on("data", (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.once("error", reject);
    archive.outputStream.once("end", () =>
      resolve(new Uint8Array(Buffer.concat(chunks))),
    );
    for (const [name, value] of entries)
      archive.addBuffer(Buffer.from(value), name);
    archive.end();
  });
}
