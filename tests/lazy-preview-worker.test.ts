import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { defined } from "./helpers/assert-defined.js";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { artifactStoragePath, waitForPreview } from "@latex-renderer/database";
import {
  sourcePipelineFixture,
  pipelineDocument,
  realPipelineImage,
} from "./helpers/source-pipeline.js";
import {
  processPreview,
  recoverPreviewRequests,
} from "../apps/renderer-worker/src/preview-processor.js";
import { previewRuntimeSelection } from "../apps/renderer-worker/src/preview-runtime-policy.js";
import * as stage from "../apps/renderer-worker/src/renderer-stage.js";
import * as commandOutput from "../deploy/scripts/command-output.mjs";
import { tryPreviewRuntimeLock } from "../deploy/scripts/image-cleanup-policy.mjs";
import * as docker from "../apps/renderer-worker/src/docker.js";
import * as artifacts from "../apps/renderer-worker/src/artifact-validator.js";

afterEach(() => vi.restoreAllMocks());

async function fixture() {
  const f = await sourcePipelineFixture();
  try {
    const job = await f.renders.createRender(
      { userId: "pipeline_user", scopes: ["mcp:render", "mcp:read"] },
      { inlineSource: pipelineDocument(3) },
    );
    await f.runNext();
    const pdf = f.database.artifacts.getDownloadable(job.id, "result.pdf");
    if (!pdf) throw new Error("Missing fixture PDF");
    for (const a of f.database.artifacts
      .listDownloadable(job.id)
      .filter(
        (a) =>
          a.type === "preview" && a.relative_path !== "previews/page-1.png",
      )) {
      f.database.raw.prepare("DELETE FROM artifacts WHERE id=?").run(a.id);
      await fs.rm(artifactStoragePath(f.storage, a));
    }
    f.database.previews.register({
      job_id: job.id,
      pdf_artifact_id: pdf.id,
      pdf_sha256: pdf.sha256,
      page_count: 3,
      runtime_image: f.config.image,
      created_at: new Date().toISOString(),
    });
    f.config.minFreeStorageBytes = 0;
    const spawn = vi
      .spyOn(stage, "runRendererStage")
      .mockImplementation(
        async (_db, _config, _job, _input, output, options) => {
          await fs.mkdir(join(output, "previews"), { recursive: true });
          await fs.writeFile(
            join(output, `previews/page-${options.page}.png`),
            Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
          );
          return { exitCode: 0, timedOut: false, stderr: "" };
        },
      );
    const claim = (page = 2) => {
      const now = new Date().toISOString();
      f.database.transaction(() =>
        f.database.previews.request(job.id, page, now),
      );
      const request = f.database.transaction(() =>
        f.database.previews.claim(f.config.workerId, now),
      );
      if (!request) throw new Error("Missing preview claim");
      return request;
    };
    return { ...f, job, pdf, spawn, claim };
  } catch (error) {
    await f.close();
    throw error;
  }
}

describe("bounded lazy preview publication (fixture conversion, no TeX)", () => {
  it
    .skipIf(realPipelineImage !== undefined)
    .each([
      "no state",
      "no catalog",
      "conversion fails",
      "cleanup in progress",
    ])(
    "uses the current image only after confirmed removal (%s)",
    async (scenario) => {
      const f = await fixture();
      try {
        const pinned = f.config.image;
        const current = `sha256:${"b".repeat(64)}`;
        const first = f.database.artifacts.getDownloadable(
          f.job.id,
          "previews/page-1.png",
        );
        const original = f.database.previews.document(f.job.id);
        f.config.image = current;
        f.config.keepPreviewRuntimes = false;
        if (scenario === "no catalog") {
          f.config.imageManagerStatePath = join(f.storage, "manager.json");
          await fs.writeFile(
            f.config.imageManagerStatePath,
            JSON.stringify({ current: { runtimeImageId: current } }),
          );
        }
        const inspect = vi
          .spyOn(docker, "runDocker")
          .mockRejectedValueOnce(
            new docker.DockerCommandExited(
              `Error response from daemon: No such image: ${pinned}\n`,
              "",
              1,
            ),
          )
          .mockResolvedValue(JSON.stringify({ Id: current }));
        const warn = vi
          .spyOn(console, "warn")
          .mockImplementation(() => undefined);
        if (scenario === "conversion fails")
          f.spawn.mockRejectedValueOnce(new Error("failed conversion"));
        if (scenario === "cleanup in progress") {
          // Claim after the manager's last database read, before Docker exits.
          const guard = defined(
            await tryPreviewRuntimeLock(f.config.databasePath, "remove"),
          );
          try {
            await processPreview(f.database, f.config, f.claim());
            expect(inspect).not.toHaveBeenCalled();
            expect(f.spawn).not.toHaveBeenCalled();
            expect(f.database.previews.get(f.job.id, 2)).toMatchObject({
              status: "queued",
              attempt: 0,
              reserved_bytes: 0,
              lease_owner: null,
            });
          } finally {
            await guard.release();
          }
        }
        await processPreview(f.database, f.config, f.claim());
        expect(inspect.mock.calls.map(([args]) => args.at(-1))).toEqual([
          pinned,
          current,
        ]);
        expect(f.spawn.mock.calls.map((call) => call[1].image)).toEqual([
          current,
        ]);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining("preview.runtime_missing"),
        );
        expect(f.database.previews.get(f.job.id, 2)?.status).toBe(
          scenario === "conversion fails" ? "failed" : "succeeded",
        );
        expect(f.database.previews.document(f.job.id)).toEqual(original);
        expect(
          f.database.artifacts.getDownloadable(f.job.id, "result.pdf"),
        ).toEqual(f.pdf);
        expect(
          f.database.artifacts.getDownloadable(f.job.id, "previews/page-1.png"),
        ).toEqual(first);
      } finally {
        await f.close();
      }
    },
  );
  it.skipIf(realPipelineImage !== undefined)(
    "does not treat ambiguous Docker failures or missing Base images as a removed Runtime",
    async () => {
      const f = await fixture();
      try {
        const pinned = f.config.image;
        const base = `sha256:${"c".repeat(64)}`;
        f.config.image = `sha256:${"b".repeat(64)}`;
        const inspect = vi
          .spyOn(docker, "runDocker")
          .mockRejectedValue(new Error("Unexpected Docker command"));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        expect(await previewRuntimeSelection(f.config, pinned)).toEqual({
          image: pinned,
        });
        expect(inspect).not.toHaveBeenCalled();
        f.config.keepPreviewRuntimes = false;
        const missing = `Error: No such image: ${pinned}`;
        for (const error of [
          new Error("Docker command timed out"),
          new Error(missing),
          new docker.DockerCommandExited(
            "Cannot connect to the Docker daemon",
            "",
            1,
          ),
          new docker.DockerCommandExited("Permission denied", "", 1),
          new docker.DockerCommandExited(
            `Error: No such image: ${base}`,
            "",
            1,
          ),
          new docker.DockerCommandExited(missing, "unexpected", 1),
          new docker.DockerCommandExited(missing, "", 125),
        ]) {
          inspect.mockRejectedValueOnce(error);
          expect(await previewRuntimeSelection(f.config, pinned)).toEqual({
            image: pinned,
          });
        }
        for (const response of [
          "{",
          "{}",
          JSON.stringify({ Id: base }),
          JSON.stringify({ Id: pinned }),
        ]) {
          inspect.mockResolvedValueOnce(response);
          expect(await previewRuntimeSelection(f.config, pinned)).toEqual({
            image: pinned,
          });
        }
        inspect
          .mockRejectedValueOnce(new docker.DockerCommandExited(missing, "", 1))
          .mockResolvedValueOnce(JSON.stringify({ Id: base }));
        await expect(previewRuntimeSelection(f.config, pinned)).rejects.toThrow(
          "Unexpected current Runtime",
        );
        f.config.imageManagerStatePath = join(f.storage, "state.json");
        await fs.writeFile(
          f.config.imageManagerStatePath,
          JSON.stringify({
            securityCatalog: { catalog: { advisories: [{}] } },
          }),
        );
        inspect
          .mockResolvedValueOnce(
            JSON.stringify({
              Id: pinned,
              Config: {
                Labels: { "jp.n624.latex-renderer.base-image-id": base },
              },
            }),
          )
          .mockRejectedValueOnce(
            new docker.DockerCommandExited(
              `Error: No such image: ${base}`,
              "",
              1,
            ),
          );
        expect(await previewRuntimeSelection(f.config, pinned)).toEqual({
          image: pinned,
        });
        expect(inspect.mock.calls.at(-1)?.[0].at(-1)).toBe(base);
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(realPipelineImage !== undefined)(
    "uses an attempt when the saved preview image cannot start",
    async () => {
      const f = await fixture();
      try {
        f.spawn.mockRestore();
        const oldImage = f.config.image;
        f.config.image = `sha256:${"1".repeat(64)}`;
        const report = vi.fn();
        f.config.outputVerificationFailed = report;
        const launch = vi
          .mocked(docker.spawnRenderer)
          .mockImplementationOnce(() => ({
            containerName: "pipeline-fixture",
            process: spawn(
              process.execPath,
              [
                "-e",
                "process.stderr.write('No such image'); process.exitCode = 125",
              ],
              {
                stdio: ["ignore", "pipe", "pipe"],
              },
            ),
            output: Promise.resolve(false),
          }));
        await processPreview(f.database, f.config, f.claim());
        expect(launch).toHaveBeenLastCalledWith(
          expect.objectContaining({ image: oldImage }),
          expect.any(String),
          1,
          expect.any(String),
          expect.any(String),
          "main.tex",
          expect.any(Array),
          expect.objectContaining({ mode: "preview", page: 2 }),
          undefined,
        );
        expect(f.database.previews.get(f.job.id, 2)).toMatchObject({
          status: "failed",
          attempt: 1,
          error_code: "PREVIEW_CONVERSION_FAILED",
          lease_owner: null,
        });
        expect(report).not.toHaveBeenCalled();
      } finally {
        await f.close();
      }
    },
  );

  it.skipIf(process.platform !== "linux").each([
    ["signed index", "valid"],
    ["signed index", "corrupt config"],
    ["pruned alias", "valid"],
    ["pruned alias", "corrupt manifest"],
    ["pruned alias", "corrupt config"],
  ] as const)(
    "checks a retained %s using %s local metadata when manifest inspection is unavailable",
    async (pin, metadata) => {
      const f = await fixture();
      try {
        const hash = (text: string) =>
          `sha256:${createHash("sha256").update(text).digest("hex")}`;
        const mediaType = "application/vnd.oci.image.manifest.v1+json";
        const platforms = ["amd64", "arm64"].map((architecture) => {
          const config = JSON.stringify({ os: "linux", architecture });
          const manifest = JSON.stringify({
            schemaVersion: 2,
            mediaType,
            config: { digest: hash(config) },
          });
          return {
            config,
            manifest,
            descriptor: {
              mediaType,
              digest: hash(manifest),
              size: Buffer.byteLength(manifest),
              platform: { os: "linux", architecture },
            },
          };
        });
        const index = {
          schemaVersion: 2,
          mediaType: "application/vnd.oci.image.index.v1+json",
          manifests: platforms.map(({ descriptor }) => descriptor),
        };
        const signedIndex = hash(JSON.stringify(index));
        const pinnedIndex = JSON.stringify(
          pin === "signed index"
            ? index
            : {
                ...index,
                annotations: {
                  "org.opencontainers.image.description": "Older Base index",
                },
              },
        );
        const pinnedBase = hash(pinnedIndex);
        const pinned = hash("pinned runtime"),
          current = hash("current runtime");
        const currentBase = hash("current base"),
          currentDigest = hash("current registry digest");
        const unrelated = hash("unrelated index");
        const repo = "ghcr.io/n624-dev/latex-renderer-texlive";
        const blobs = join(f.root, "blobs", "sha256");
        await fs.mkdir(blobs, { recursive: true });
        await fs.writeFile(join(blobs, pinnedBase.slice(7)), pinnedIndex);
        for (const { config, manifest, descriptor } of platforms) {
          await fs.writeFile(
            join(blobs, descriptor.digest.slice(7)),
            metadata === "corrupt manifest" ? "{}" : manifest,
          );
          await fs.writeFile(
            join(blobs, hash(config).slice(7)),
            metadata === "corrupt config" ? "{}" : config,
          );
        }
        execFileSync("tar", [
          "--format=pax",
          "-C",
          f.root,
          "-cf",
          join(f.root, "base.tar"),
          "blobs",
        ]);
        const capture = commandOutput.runCapture;
        const saved = vi
          .spyOn(commandOutput, "runCapture")
          .mockImplementation((command, args, options) => {
            expect(command).toBe("/usr/bin/docker");
            expect(args).toEqual(["image", "save", "--", pinnedBase]);
            return capture(
              "/usr/bin/cat",
              ["--", join(f.root, "base.tar")],
              options,
            );
          });
        vi.stubEnv("DOCKER_HOST", undefined);
        vi.stubEnv("RENDERER_RUNTIME_MODE", "classic");
        vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          return Promise.resolve(
            url.startsWith("https://ghcr.io/token?")
              ? Response.json({ token: "fixture" })
              : new Response(null, { status: 404 }),
          );
        });
        const runtime = (Id: string, baseId: string) => ({
          Id,
          Config: {
            Labels: { "jp.n624.latex-renderer.base-image-id": baseId },
          },
        });
        const base = (Id: string, digest: string) => ({
          Id,
          RepoDigests: [`${repo}@${digest}`],
          Os: "linux",
          Architecture: process.arch === "arm64" ? "arm64" : "amd64",
          Config: {
            Labels: { "jp.n624.latex-renderer.base-kind": "texlive-only-v1" },
          },
        });
        const images = new Map<string, unknown>([
          [pinned, runtime(pinned, pinnedBase)],
          [pinnedBase, { ...base(pinnedBase, pinnedBase), RepoDigests: [] }],
          [current, runtime(current, currentBase)],
          [
            currentBase,
            { ...base(currentBase, currentDigest), RepoDigests: [] },
          ],
        ]);
        vi.spyOn(docker, "runDocker").mockImplementation((args) =>
          Promise.resolve(JSON.stringify(images.get(args.at(-1) ?? ""))),
        );
        const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
        f.config.image = current;
        f.config.imageManagerStatePath = join(
          f.root,
          "image-manager-state.json",
        );
        f.database.raw
          .prepare(
            "UPDATE job_preview_documents SET runtime_image=? WHERE job_id=?",
          )
          .run(pinned, f.job.id);
        const now = Date.now();
        const publishedAt = new Date(now - 60_000).toISOString();
        const expiresAt = new Date(now + 60_000).toISOString();
        await fs.writeFile(
          f.config.imageManagerStatePath,
          JSON.stringify({
            current: {
              runtimeImageId: current,
              baseImageId: currentBase,
              baseDigest: currentDigest,
              baseNativeDigests: [hash("current manifest"), currentBase],
              runtimeBuildProof: {
                version: 1,
                runtimeImageId: current,
                baseImageId: currentBase,
                baseDigest: currentDigest,
              },
            },
            securityCatalog: {
              confirmedUntil: now + 60_000,
              catalog: {
                version: 2,
                sourceCommit: "a".repeat(40),
                publishedAt,
                advisories: [
                  {
                    id: "LR-PIN",
                    cves: ["CVE-2026-12345"],
                    affected: { digests: [signedIndex] },
                    fixedDigest: currentDigest,
                    publishedAt,
                    expiresAt,
                  },
                  {
                    id: "LR-UNRELATED",
                    cves: ["CVE-2026-23456"],
                    affected: { digests: [unrelated] },
                    publishedAt,
                    expiresAt,
                  },
                ],
                platformDigests: {
                  [signedIndex]: platforms.flatMap(({ config, descriptor }) => [
                    hash(config),
                    descriptor.digest,
                  ]),
                  [unrelated]: [hash("unrelated config")],
                },
              },
            },
          }),
        );
        await processPreview(f.database, f.config, f.claim());
        expect(saved).toHaveBeenCalled();
        expect(f.spawn.mock.calls[0]?.[1].image).toBe(
          metadata === "valid" ? current : pinned,
        );
        expect(f.database.previews.get(f.job.id, 2)?.status).toBe("succeeded");
        if (metadata !== "valid") {
          expect(warning).toHaveBeenCalledWith(
            expect.stringContaining(
              "preview.advisory_applicability_unresolved",
            ),
          );
          expect(warning).toHaveBeenCalledWith(
            expect.stringContaining("LR-UNRELATED"),
          );
        } else expect(warning).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
        await f.close();
      }
    },
  );

  it.each([
    "affected without replacement",
    "affected-only with separate signed fix",
    "unaffected",
    "verified replacement",
    "verified replacement with preview retention disabled",
    "verified replacement after Base cleanup",
    "cleaned index ID with verified replacement",
    "cleaned index ID without replacement",
    "replacement conversion failure",
    "replacement loses lease",
    "missing build proof",
    "legacy build proof",
    "proof changed during inspection",
    "missing checkpoint",
    "unconfirmed checkpoint",
    "stale checkpoint",
    "checkpoint changed during inspection",
    "revoked checkpoint after new head download fails",
    "unresolved snapshot range",
    "unresolved range alongside digest match",
    "verified recorded snapshot date",
    "verified replacement for a locally built Base",
    "verified replacement using a retired Base identity",
    "replacement lacks a pinned signed CVE",
    "verified replacement for an older pin with no saved identity",
    "verified replacement for an older pin whose signed index was pruned",
  ] as const)(
    "checks the document's pinned Runtime before starting conversion with %s evidence",
    async (kind) => {
      const f = await fixture();
      try {
        const digest = (digit: string) => `sha256:${digit.repeat(64)}`;
        if (kind === "verified replacement with preview retention disabled")
          f.config.keepPreviewRuntimes = false;
        const pinned = digest("1");
        const current = digest("4"),
          currentBase = digest("5"),
          currentDigest = digest("6");
        const affectedIndex = digest("9");
        const cleanedIndex =
          kind === "cleaned index ID with verified replacement" ||
          kind === "cleaned index ID without replacement";
        const pinnedBase = cleanedIndex ? affectedIndex : digest("2");
        const danglingPin =
          kind ===
          "verified replacement for an older pin whose signed index was pruned";
        const olderPin =
          kind ===
            "verified replacement for an older pin with no saved identity" ||
          danglingPin;
        const manifest = JSON.stringify({
          schemaVersion: 2,
          mediaType: "application/vnd.oci.image.manifest.v1+json",
          config: { digest: pinnedBase },
        });
        const pinnedDigest = olderPin
          ? `sha256:${createHash("sha256").update(manifest).digest("hex")}`
          : digest("3");
        const locallyBuilt =
          kind === "verified replacement for a locally built Base";
        const retiredBase =
          kind === "verified replacement using a retired Base identity";
        const storedCve = kind === "replacement lacks a pinned signed CVE";
        const repo = "ghcr.io/n624-dev/latex-renderer-texlive";
        f.config.image = current;
        f.config.imageManagerStatePath = join(
          f.root,
          "image-manager-state.json",
        );
        f.database.raw
          .prepare(
            "UPDATE job_preview_documents SET runtime_image=? WHERE job_id=?",
          )
          .run(pinned, f.job.id);
        const now = Date.now();
        const advisory = {
          id: "LR-DEFERRED-PREVIEW",
          cves: ["CVE-2026-12345"],
          fixedDigest:
            kind === "affected without replacement" ||
            kind === "cleaned index ID without replacement"
              ? digest("7")
              : currentDigest,
          affected: {
            digests: [kind === "unaffected" ? digest("8") : affectedIndex],
          },
          publishedAt: new Date(now - 60_000).toISOString(),
          expiresAt: new Date(now + 60_000).toISOString(),
        };
        const rangeAdvisory = {
          ...advisory,
          id: "LR-PINNED-RANGE",
          cves: ["CVE-2026-23456"],
          affected: {
            snapshotRange: { from: "2026-11-01", through: "2026-11-30" },
          },
          fixedDigest: digest("a"),
        };
        const { id, cves, affected, publishedAt, expiresAt } = advisory;
        const affectedOnly = { id, cves, affected, publishedAt, expiresAt };
        const advisories =
          kind === "affected-only with separate signed fix"
            ? [
                affectedOnly,
                {
                  ...advisory,
                  id: "LR-SEPARATE-FIX",
                  affected: { digests: [digest("8")] },
                },
              ]
            : locallyBuilt || retiredBase || olderPin
              ? [
                  advisory,
                  {
                    ...affectedOnly,
                    id: "LR-UNRELATED",
                    affected: { digests: [digest("8")] },
                  },
                ]
              : kind === "unresolved snapshot range"
                ? [rangeAdvisory]
                : kind === "unresolved range alongside digest match" ||
                    kind === "verified recorded snapshot date"
                  ? [advisory, rangeAdvisory]
                  : [advisory];
        const statePath = f.config.imageManagerStatePath;
        const state = {
          current: {
            runtimeImageId: current,
            baseImageId: currentBase,
            baseDigest: currentDigest,
            baseNativeDigests: [digest("b"), currentBase],
            ...(kind === "missing build proof"
              ? {}
              : {
                  runtimeBuildProof: {
                    ...(kind === "legacy build proof" ? {} : { version: 1 }),
                    runtimeImageId: current,
                    baseImageId: currentBase,
                    baseDigest: currentDigest,
                  },
                }),
          },
          ...(retiredBase
            ? {
                retiredBases: {
                  [pinnedBase]: {
                    [pinnedDigest]: {
                      baseImageId: pinnedBase,
                      baseDigest: pinnedDigest,
                      baseRef: `${repo}@${pinnedDigest}`,
                      baseNativeDigests: [digest("c"), pinnedBase],
                      snapshotDate: "2026-10-31",
                    },
                  },
                },
              }
            : olderPin
              ? {}
              : {
                  previous: {
                    runtimeImageId: pinned,
                    baseImageId: pinnedBase,
                    baseDigest: locallyBuilt ? pinnedBase : pinnedDigest,
                    baseRef: locallyBuilt
                      ? pinnedBase
                      : `${repo}@${pinnedDigest}`,
                    baseNativeDigests: locallyBuilt
                      ? [pinnedBase]
                      : [digest("c"), pinnedBase],
                    ...(locallyBuilt ? { baseLocalBuild: true } : {}),
                    ...(kind === "verified recorded snapshot date"
                      ? { snapshotDate: "2026-10-31" }
                      : {}),
                    ...(storedCve
                      ? { securityUpdate: { cves: ["CVE-2026-88888"] } }
                      : {}),
                  },
                }),
          securityCatalog: {
            ...(kind === "unconfirmed checkpoint"
              ? {}
              : {
                  confirmedUntil:
                    kind === "revoked checkpoint after new head download fails"
                      ? null
                      : kind === "stale checkpoint"
                        ? now
                        : now + 60_000,
                }),
            catalog: {
              publishedAt: advisory.publishedAt,
              advisories,
              platformDigests: {
                [affectedIndex]: danglingPin
                  ? [pinnedDigest, pinnedBase, digest("7"), digest("a")].sort()
                  : [pinnedDigest, digest("2")],
                [digest("8")]: [digest("e")],
              },
            },
          },
        };
        await fs.writeFile(
          statePath,
          JSON.stringify(kind === "missing checkpoint" ? {} : state),
        );
        const runtime = (Id: string, baseId: string) => ({
          Id,
          Config: {
            Labels: {
              "jp.n624.latex-renderer.base-image-id": baseId,
              "jp.n624.latex-renderer.runtime-kind": "managed-local-v1",
            },
          },
        });
        const base = (Id: string, registryDigest: string) => ({
          Id,
          RepoDigests:
            (locallyBuilt || danglingPin) && Id === pinnedBase
              ? []
              : [`${repo}@${registryDigest}`],
          Os: "linux",
          Architecture: process.arch === "arm64" ? "arm64" : "amd64",
          Config: {
            Labels: {
              "jp.n624.latex-renderer.base-kind": "texlive-only-v1",
              ...(Id === currentBase
                ? {
                    "jp.n624.latex-renderer.texlive.repository":
                      "https://archive.example/tlnet-archive/2026/12/01/tlnet",
                  }
                : {}),
            },
          },
        });
        const images = new Map<string, unknown>([
          [pinned, runtime(pinned, pinnedBase)],
          [pinnedBase, base(pinnedBase, pinnedDigest)],
          [current, runtime(current, currentBase)],
          [currentBase, base(currentBase, currentDigest)],
        ]);
        const fallback = kind === "replacement conversion failure";
        const lost = kind === "replacement loses lease";
        const replaced =
          fallback ||
          lost ||
          kind === "verified replacement" ||
          kind === "verified replacement with preview retention disabled" ||
          kind === "verified replacement after Base cleanup" ||
          kind === "cleaned index ID with verified replacement" ||
          kind === "verified recorded snapshot date" ||
          locallyBuilt ||
          retiredBase ||
          olderPin;
        const manifestsURL =
          "https://ghcr.io/v2/n624-dev/latex-renderer-texlive/manifests";
        const manifestURL = `${manifestsURL}/${pinnedDigest}`;
        const registry = olderPin
          ? vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
              const url =
                typeof input === "string"
                  ? input
                  : input instanceof URL
                    ? input.href
                    : input.url;
              if (url.startsWith("https://ghcr.io/token?"))
                return Promise.resolve(Response.json({ token: "fixture" }));
              if (url === manifestURL)
                return Promise.resolve(
                  new Response(manifest, {
                    headers: { "docker-content-digest": pinnedDigest },
                  }),
                );
              return Promise.resolve(new Response(null, { status: 404 }));
            })
          : undefined;
        const inspect = vi
          .spyOn(docker, "runDocker")
          .mockImplementation(async (args) => {
            const reference = args.at(-1) ?? "";
            if (
              (cleanedIndex ||
                kind === "verified replacement after Base cleanup") &&
              reference === pinnedBase
            )
              throw new Error("Base image has been cleaned up");
            if (
              kind === "checkpoint changed during inspection" &&
              reference === currentBase
            )
              await fs.writeFile(
                statePath,
                JSON.stringify({
                  ...state,
                  securityCatalog: {
                    ...state.securityCatalog,
                    confirmedUntil: now,
                  },
                }),
              );
            if (
              kind === "proof changed during inspection" &&
              reference === currentBase
            )
              await fs.writeFile(
                statePath,
                JSON.stringify({
                  ...state,
                  current: { ...state.current, runtimeBuildProof: undefined },
                }),
              );
            return JSON.stringify(images.get(reference));
          });
        const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
        const request = f.claim();
        let elapsed = 0;
        if (fallback || lost) {
          if (fallback) {
            vi.useFakeTimers({ toFake: ["Date"] });
            vi.setSystemTime(now);
          }
          f.spawn.mockImplementationOnce(
            async (_db, _config, _job, _input, output) => {
              await fs.writeFile(
                join(output, "replacement-output"),
                "discard me",
              );
              if (lost)
                f.database.raw
                  .prepare("UPDATE job_preview_requests SET lease_expires_at=?")
                  .run("1970-01-01T00:00:00.000Z");
              elapsed += 65_000;
              if (fallback) vi.setSystemTime(now + elapsed);
              return {
                exitCode: 1,
                timedOut: false,
                stderr: "Cannot convert retained PDF",
              };
            },
          );
          if (fallback)
            f.spawn.mockImplementationOnce(
              async (_db, config, _job, _input, output) => {
                expect(config.image).toBe(pinned);
                expect(await fs.readdir(output)).toEqual([]);
                await fs.mkdir(join(output, "previews"));
                await fs.writeFile(
                  join(output, "previews/page-2.png"),
                  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
                );
                elapsed += 60_000;
                vi.setSystemTime(now + elapsed);
                return { exitCode: 0, timedOut: false, stderr: "" };
              },
            );
        }
        await processPreview(f.database, f.config, request);
        if (lost) {
          expect(f.spawn).toHaveBeenCalledTimes(1);
          expect(
            f.database.artifacts.getDownloadable(
              f.job.id,
              "previews/page-2.png",
            ),
          ).toBeUndefined();
          return;
        }
        if (kind !== "missing checkpoint")
          expect(inspect.mock.calls[0]?.[0].at(-1)).toBe(pinned);
        expect(f.spawn.mock.calls[0]?.[1].image).toBe(
          replaced ? current : pinned,
        );
        if (registry)
          expect(registry).toHaveBeenCalledWith(
            manifestURL,
            expect.any(Object),
          );
        if (danglingPin)
          expect(registry).toHaveBeenCalledWith(
            `${manifestsURL}/${affectedIndex}`,
            expect.any(Object),
          );
        expect(f.database.previews.get(f.job.id, 2)?.status).toBe("succeeded");
        if (fallback) {
          expect(f.spawn).toHaveBeenCalledTimes(2);
          expect(warning).toHaveBeenCalledWith(
            expect.stringContaining(advisory.id),
          );
        } else if (storedCve) {
          expect(warning).toHaveBeenCalledWith(
            expect.stringContaining(
              "lacks signed evidence for the required CVEs",
            ),
          );
        } else if (replaced || kind === "unaffected")
          expect(warning).not.toHaveBeenCalled();
        else if (
          kind === "unresolved snapshot range" ||
          kind === "unresolved range alongside digest match"
        ) {
          expect(warning).toHaveBeenCalledWith(
            expect.stringContaining(rangeAdvisory.id),
          );
          expect(
            inspect.mock.calls.some(([args]) => args.at(-1) === current),
          ).toBe(false);
        } else if (kind === "missing checkpoint")
          expect(warning).toHaveBeenCalledWith(
            expect.stringContaining(
              "No confirmed fresh signed advisory checkpoint",
            ),
          );
        else
          expect(warning).toHaveBeenCalledWith(
            expect.stringContaining(advisory.id),
          );
        expect(
          f.database.artifacts.getDownloadable(f.job.id, "result.pdf"),
        ).toEqual(f.pdf);
      } finally {
        vi.useRealTimers();
        await f.close();
      }
    },
  );

  it("keeps running ordinary renders on the affected image and warns with advisory and CVE IDs", async () => {
    const f = await sourcePipelineFixture();
    try {
      const path = join(f.root, "image-manager-state.json");
      f.config.imageManagerStatePath = path;
      const affected = {
        id: "LR-RENDER",
        cves: ["CVE-2026-12345"],
        affected: { digests: ["sha256:" + "a".repeat(64)] },
        fixedDigest: "sha256:" + "b".repeat(64),
        publishedAt: new Date(Date.now() - 60_000).toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      await fs.writeFile(
        path,
        JSON.stringify({
          current: {
            runtimeImageId: f.config.image,
            baseDigest: affected.affected.digests[0],
          },
          securityCatalog: {
            confirmedUntil: 0,
            catalog: { advisories: [affected] },
          },
        }),
      );
      const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
      const job = await f.renders.createRender(
        { userId: "pipeline_user", scopes: ["mcp:render", "mcp:read"] },
        { inlineSource: pipelineDocument(2) },
      );
      await f.runNext();
      expect(
        f.database.artifacts.getDownloadable(job.id, "result.pdf"),
      ).toBeDefined();
      expect(warning).toHaveBeenCalledWith(
        expect.stringMatching(
          /Running an affected image.*LR-RENDER.*CVE-2026-12345/,
        ),
      );
    } finally {
      await f.close();
    }
  });

  it("queues only authenticated HTTP access, waits on the existing URL and advertises real metadata separately from page count", async () => {
    const f = await fixture();
    const controller = new AbortController();
    let pending: Promise<void> | undefined;
    try {
      const row = defined(f.database.jobs.get(f.job.id)),
        ticket = {
          jobTicket: await f.tickets.issueJob(
            {
              jobId: f.job.id,
              userId: row.user_id,
              serviceAccountId: row.service_account_id,
              apiKeyId: row.api_key_id,
              userSecurityVersion: 1,
              serviceAccountSecurityVersion: 1,
            },
            "oauth:mcp",
          ),
        },
        url = f.client.previewUrl(f.job.id, "page-2.png");
      expect((await fetch(url)).status).toBe(401);
      expect(f.database.previews.get(f.job.id, 2)).toBeUndefined();
      await expect(f.outsider.renewJobTicket(f.job.id)).rejects.toMatchObject({
        status: 404,
      });
      const before = await f.client.job(f.job.id, ticket.jobTicket);
      expect(before.previewPageCount).toBe(3);
      expect(before.previews).toHaveLength(1);
      pending = delay(750).then(() =>
        f.client.preparePreview(f.job.id, 2, ticket.jobTicket, {
          signal: controller.signal,
        }),
      );
      await Promise.race([
        pending,
        vi.waitUntil(() => f.database.previews.get(f.job.id, 2), {
          timeout: 8_000,
          message: `No HTTP preview queued for ${f.job.id}, page 2`,
        }),
      ]);
      const request = f.database.previews.claim(
        f.config.workerId,
        new Date().toISOString(),
      );
      if (!request) throw new Error("HTTP did not queue preview");
      await processPreview(f.database, f.config, request);
      await pending;
      const after = await f.client.job(f.job.id, ticket.jobTicket);
      expect(after.previews).toHaveLength(2);
      expect(after.previewPageCount).toBe(3);
      const png = defined(
        after.previews.find((a) => a.relativePath === "previews/page-2.png"),
      );
      await f.client.download(
        url,
        ticket.jobTicket,
        join(f.root, "verified-page.png"),
        png,
      );
      expect((await fs.stat(join(f.root, "verified-page.png"))).size).toBe(8);
    } finally {
      controller.abort();
      await pending?.catch(() => {});
      await f.close();
    }
  });
  it("offers all valid pages to Remote MCP without fabricating ungenerated artifact hashes", async () => {
    const f = await fixture();
    let pending: ReturnType<typeof f.renders.artifact> | undefined;
    try {
      const identity = {
        userId: "pipeline_user",
        scopes: ["mcp:read"] as const,
      };
      const summary = f.renders.job(identity, f.job.id);
      expect(summary.previewPages).toEqual([1, 2, 3]);
      expect(
        summary.artifacts.filter((a) => a.type === "preview"),
      ).toHaveLength(1);
      pending = f.renders.artifact(identity, f.job.id, "previews/page-3.png");
      for (let n = 0; n < 100 && !f.database.previews.get(f.job.id, 3); n++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      const request = f.database.previews.claim(
        f.config.workerId,
        new Date().toISOString(),
      );
      if (!request) throw new Error("MCP did not queue preview");
      await processPreview(f.database, f.config, request);
      expect((await pending).bytes).toHaveLength(8);
    } finally {
      await pending?.catch(() => {});
      await f.close();
    }
  });
  it("publishes a real checksummed PNG into an immutable generation and charges actual bytes without changing the Job/PDF/deadline", async () => {
    const f = await fixture();
    try {
      const before = defined(f.database.jobs.get(f.job.id)),
        request = f.claim(),
        [png] = await Promise.all([
          waitForPreview(f.database, f.job.id, 2),
          delay(1_200).then(() =>
            processPreview(f.database, f.config, request),
          ),
        ]),
        after = defined(f.database.jobs.get(f.job.id));
      expect(png.size).toBe(8);
      expect(png.storage_generation).toBeGreaterThan(2 ** 40);
      expect(await fs.readFile(artifactStoragePath(f.storage, png))).toEqual(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      );
      expect(after.output_size).toBe((before.output_size ?? 0) + 8);
      expect(after.status).toBe(before.status);
      expect(after.completed_at).toBe(before.completed_at);
      expect(
        f.database.artifacts.getDownloadable(f.job.id, "result.pdf"),
      ).toEqual(f.pdf);
      expect(f.database.previews.get(f.job.id, 2)).toMatchObject({
        status: "succeeded",
        reserved_bytes: 0,
      });
      expect(
        await fs.readdir(join(f.storage, "jobs", f.job.id, "preview-attempts")),
      ).toEqual([]);
    } finally {
      await f.close();
    }
  });
  it("reserves a preview using an owner grant above the host default", async () => {
    const f = await fixture();
    try {
      const job = defined(f.database.jobs.get(f.job.id));
      f.database.settings.upsert(
        "max_user_storage_bytes",
        1,
        "test",
        new Date().toISOString(),
      );
      f.database.settings.setUserLimit(
        job.user_id,
        "max_user_storage_bytes",
        100 * 1024 ** 2,
        true,
      );
      await processPreview(f.database, f.config, f.claim());
      expect(f.database.previews.get(f.job.id, 2)).toMatchObject({
        status: "succeeded",
        reserved_bytes: 0,
      });
    } finally {
      await f.close();
    }
  });
  it.each(["quota", "expired", "checksum", "conversion", "ENOSPC"])(
    "preserves PDF and never publishes an unfinished %s preview",
    async (failure) => {
      const f = await fixture();
      try {
        const request = f.claim(),
          original = defined(f.database.jobs.get(f.job.id));
        if (failure === "quota")
          f.database.settings.upsert(
            "max_user_storage_bytes",
            1,
            "fixture",
            new Date().toISOString(),
          );
        if (failure === "expired")
          f.database.raw
            .prepare(
              "UPDATE jobs SET completed_at='2000-01-01T00:00:00.000Z' WHERE id=?",
            )
            .run(f.job.id);
        if (failure === "checksum")
          await fs.writeFile(
            artifactStoragePath(f.storage, f.pdf),
            "%PDF-changed",
          );
        if (failure === "conversion")
          f.spawn.mockResolvedValue({
            exitCode: 84,
            timedOut: false,
            stderr: "",
          });
        if (failure === "ENOSPC")
          vi.spyOn(artifacts, "publishArtifacts").mockRejectedValueOnce(
            Object.assign(new Error("full"), { code: "ENOSPC" }),
          );
        await processPreview(f.database, f.config, request);
        expect(
          f.database.artifacts
            .listDownloadable(f.job.id)
            .some((a) => a.relative_path === "previews/page-2.png"),
        ).toBe(false);
        expect(f.database.jobs.get(f.job.id)?.status).toBe(original.status);
        expect(f.database.previews.get(f.job.id, 2)).toMatchObject({
          status: "failed",
          reserved_bytes: 0,
        });
        if (["quota", "expired", "checksum"].includes(failure))
          expect(f.spawn).not.toHaveBeenCalled();
      } finally {
        await f.close();
      }
    },
  );
  it("keeps unknown-daemon work protected, fences the stale publisher and recovers only after verified stop", async () => {
    const f = await fixture();
    try {
      const request = f.claim();
      f.spawn.mockRejectedValue(new docker.RendererCleanupDeferred("unknown"));
      await expect(
        processPreview(f.database, f.config, request),
      ).rejects.toBeInstanceOf(docker.RendererCleanupDeferred);
      const retained = defined(f.database.previews.get(f.job.id, 2));
      expect(retained.reserved_bytes).toBeGreaterThan(0);
      expect(
        f.database.previews.claim("other", new Date().toISOString()),
      ).toBeUndefined();
      f.database.raw
        .prepare(
          "UPDATE job_preview_requests SET lease_expires_at='2000-01-01T00:00:00.000Z' WHERE sequence=?",
        )
        .run(request.sequence);
      const stop = vi
        .spyOn(docker, "dockerStopVerified")
        .mockRejectedValue(new Error("unavailable"));
      await recoverPreviewRequests(f.database, f.config);
      expect(f.database.previews.owns(request, f.config.workerId)).toBe(false);
      expect(f.database.previews.get(f.job.id, 2)?.reserved_bytes).toBe(
        retained.reserved_bytes,
      );
      f.database.raw
        .prepare(
          "UPDATE job_preview_requests SET lease_expires_at='2000-01-01T00:00:00.000Z' WHERE sequence=?",
        )
        .run(request.sequence);
      stop.mockResolvedValue();
      await recoverPreviewRequests(f.database, f.config);
      expect(f.database.previews.get(f.job.id, 2)).toMatchObject({
        status: "failed",
        reserved_bytes: 0,
        error_code: "PREVIEW_INTERRUPTED",
      });
      expect(stop).toHaveBeenLastCalledWith(
        docker.rendererContainerName(f.job.id, request.attempt, 2),
      );
      expect(
        f.database.artifacts.getDownloadable(f.job.id, "result.pdf"),
      ).toEqual(f.pdf);
    } finally {
      await f.close();
    }
  });
  it("serializes ordinary renderer claims and preview claims even after lease expiry", async () => {
    const f = await fixture();
    try {
      const other = await f.renders.createRender(
        { userId: "pipeline_user", scopes: ["mcp:render", "mcp:read"] },
        { inlineSource: pipelineDocument() },
      );
      const request = f.claim();
      f.database.raw
        .prepare(
          "UPDATE job_preview_requests SET lease_expires_at='2000-01-01T00:00:00.000Z' WHERE sequence=?",
        )
        .run(request.sequence);
      expect(
        f.database.worker.claimNext(
          "other",
          new Date().toISOString(),
          new Date(Date.now() + 30000).toISOString(),
        ),
      ).toBeUndefined();
      f.database.previews.finish(
        request,
        f.config.workerId,
        new Date().toISOString(),
        "INTERRUPTED",
      );
      const ordinary = f.database.worker.claimNext(
        "other",
        new Date().toISOString(),
        new Date(Date.now() + 30000).toISOString(),
      );
      expect(ordinary?.id).toBe(other.id);
      f.database.previews.request(f.job.id, 3, new Date().toISOString());
      expect(
        f.database.previews.claim("preview", new Date().toISOString()),
      ).toBeUndefined();
    } finally {
      await f.close();
    }
  });
});
