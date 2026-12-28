import { verifyBuilderImage } from "../../../deploy/scripts/runtime-builder-image.mjs";
import { readFile } from "node:fs/promises";
import { get } from "node:http";
import console from "node:console";
import { registryClient } from "../../../deploy/scripts/ghcr-base-publication.mjs";
import { resolveBaseIdentity } from "../../../deploy/scripts/base-native-identity.mjs";
import {
  hasTrustedRuntimeBuildProof,
  snapshotDateFromRepository,
  type RuntimeBuildProof,
} from "../../../deploy/scripts/runtime-image-identity.mjs";
import {
  type Advisory,
  type AdvisoryCheckpoint,
  type BaseIdentity,
  affectedImageWarning,
  advisoryPolicy,
  decideReplacement,
  hasFreshAdvisoryCheckpoint,
} from "../../../deploy/scripts/security-advisories.mjs";
import type { WorkerConfig } from "./config.js";
import {
  DockerCommandExited,
  readDockerBaseMetadata,
  runDocker,
} from "./docker.js";

const imageId = /^sha256:[a-f0-9]{64}$/;
type Image = {
  Id: string;
  Os?: string;
  Architecture?: string;
  RepoDigests?: string[];
  Config?: { Labels?: Record<string, string> };
};
type BaseRecord = {
  baseImageId: string;
  baseRef?: string;
  baseDigest: string;
  runtimeBuildProof?: RuntimeBuildProof;
  baseRepoDigests?: string[];
  baseNativeDigests?: string[];
  baseLocalBuild?: boolean;
  baseNativePlatform?: BaseIdentity["nativePlatform"];
  snapshotDate?: string;
  securityUpdate?: { cves: string[] };
};
type Runtime = BaseRecord & { runtimeImageId: string };
type AdvisoryState = {
  current?: Runtime | null;
  previous?: Runtime | null;
  securityCatalog?: AdvisoryCheckpoint;
  retiredBases?: Record<string, Record<string, BaseRecord>>;
};

async function inspect(reference: string): Promise<Image> {
  return JSON.parse(
    await runDocker([
      "image",
      "inspect",
      "--format",
      "{{json .}}",
      "--",
      reference,
    ]),
  ) as Image;
}

async function inspectRuntime(reference: string, inspected?: Image) {
  const runtime = inspected ?? (await inspect(reference));
  const labels = runtime.Config?.Labels;
  const baseId = labels?.["jp.n624.latex-renderer.base-image-id"];
  if (
    !imageId.test(runtime.Id) ||
    (imageId.test(reference) && runtime.Id !== reference) ||
    !baseId ||
    !imageId.test(baseId)
  )
    throw new Error("Preview Runtime has no managed Base identity");
  return {
    id: runtime.Id,
    baseId,
    managed:
      labels["jp.n624.latex-renderer.runtime-kind"] === "managed-local-v1",
    snapshotDate: snapshotDateFromRepository(
      labels["jp.n624.latex-renderer.texlive.repository"],
    ),
  };
}

async function runtimeBase(
  runtime: Awaited<ReturnType<typeof inspectRuntime>>,
  checkpoint: AdvisoryCheckpoint | undefined,
  saved: BaseIdentity | undefined,
  allowMissing = false,
) {
  const signal = AbortSignal.timeout(2_000);
  const base = await resolveBaseIdentity(
    runtime.baseId,
    saved,
    {
      os: "linux",
      architecture: process.arch === "x64" ? "amd64" : process.arch,
    },
    {
      inspect,
      validateLocal(image) {
        if (
          image.Config?.Labels?.["jp.n624.latex-renderer.base-kind"] !==
          "texlive-only-v1"
        )
          throw new Error("Preview Runtime Base could not be verified");
      },
      bindings: advisoryPolicy(checkpoint)?.platformDigests,
      registry: registryClient({
        fetchImpl: (url, init) => fetch(url, { ...init, signal }),
      }),
      inspectIndex: (id) => inspectBaseIndex(id, signal),
      metadataTimeoutMs: 15_000,
      readMetadata: readDockerBaseMetadata,
    },
  );
  if (base.localMissing && (!allowMissing || !runtime.managed))
    throw new Error("Preview Runtime Base is unavailable");
  const snapshotDate =
    snapshotDateFromRepository(
      base.local?.Config?.Labels?.["jp.n624.latex-renderer.texlive.repository"],
    ) ?? runtime.snapshotDate;
  if (
    snapshotDate &&
    saved?.snapshotDate &&
    snapshotDate !== saved.snapshotDate
  )
    throw new Error("Preview Base snapshot does not match the saved Base");
  return { ...base, snapshotDate: snapshotDate ?? base.snapshotDate };
}

async function readAdvisoryState(path: string): Promise<AdvisoryState> {
  return JSON.parse(await readFile(path, "utf8")) as AdvisoryState;
}

export async function verifyManagerAdmission(config: WorkerConfig) {
  if (
    process.env.RENDERER_MANAGER_BUILDER !== "true" ||
    !config.imageManagerStatePath
  )
    return;
  const { current } = await readAdvisoryState(config.imageManagerStatePath);
  if (!current || current.runtimeImageId !== config.image)
    throw new Error("Runtime differs from manager state");
  const info = await inspect(config.image);
  if (info.Id !== config.image) throw new Error("Unexpected Runtime image ID");
  if (current.runtimeBuildProof?.builder === "manager")
    verifyBuilderImage(info, current.runtimeBuildProof, config.image);
}

export async function hasCommittedRuntime({
  image,
  imageManagerStatePath,
}: Pick<WorkerConfig, "image" | "imageManagerStatePath">): Promise<boolean> {
  if (!imageManagerStatePath) return false;
  try {
    const state = await readAdvisoryState(imageManagerStatePath);
    return state.current?.runtimeImageId === image;
  } catch {
    return false;
  }
}

function recordedBase(record: BaseRecord) {
  return {
    ref: record.baseRef,
    imageId: record.baseImageId,
    digest: record.baseDigest,
    digests: record.baseRepoDigests,
    nativeDigests: record.baseNativeDigests,
    nativePlatform: record.baseNativePlatform,
    localBuild: record.baseLocalBuild,
    snapshotDate: record.snapshotDate,
    securityUpdate: record.securityUpdate,
  };
}

function originalBase(
  state: AdvisoryState,
  original: Awaited<ReturnType<typeof inspectRuntime>>,
): BaseIdentity {
  const active = [state.current, state.previous].filter(
    (row): row is Runtime => row?.baseImageId === original.baseId,
  );
  const retired = Object.values(state.retiredBases?.[original.baseId] ?? {});
  const records = [...active, ...retired];
  const saved =
    active.find((row) => row.runtimeImageId === original.id) ??
    records.find((row) => row.baseNativeDigests?.length === 2) ??
    records[0];
  return {
    ...(saved && recordedBase(saved)),
    digests: [
      ...new Set(
        records.flatMap((row) => [
          row.baseDigest,
          ...(row.baseRepoDigests ?? []),
        ]),
      ),
    ],
    securityUpdate: {
      cves: [
        ...new Set(records.flatMap((row) => row.securityUpdate?.cves ?? [])),
      ],
    },
  };
}

async function inspectBaseIndex(id: string, signal: AbortSignal) {
  const host = process.env.DOCKER_HOST;
  if (!host?.startsWith("unix:///") || process.env.DOCKER_CONTEXT) return null;
  return new Promise<unknown>((resolve, reject) => {
    const request = get(
      {
        socketPath: host.slice("unix://".length),
        path: `/v1.48/images/${encodeURIComponent(id)}/json?manifests=true`,
        signal,
      },
      (response) => {
        response.on("error", reject);
        if (response.statusCode !== 200) {
          response.destroy();
          resolve(null);
          return;
        }
        response.setEncoding("utf8");
        let body = "";
        response.on("data", (chunk: string) => {
          body += chunk;
          if (body.length > 2 * 1024 * 1024)
            request.destroy(new Error("Docker response exceeds limit"));
        });
        response.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        });
      },
    );
    request.on("error", reject);
  });
}

function warnAffected(runtimeImageId: string, entries: Advisory[]) {
  const warning = affectedImageWarning(entries);
  if (warning)
    console.warn(
      JSON.stringify({
        event: "renderer.running_affected_image",
        runtimeImageId,
        ...warning,
      }),
    );
}

export async function warnIfRunningAffectedImage(
  config: WorkerConfig,
): Promise<void> {
  if (!config.imageManagerStatePath) return;
  try {
    const state = await readAdvisoryState(config.imageManagerStatePath);
    const runtime = [state.current, state.previous].find(
      (row) => row?.runtimeImageId === config.image,
    );
    if (runtime) {
      const decision = decideReplacement(
        recordedBase(runtime),
        null,
        state.securityCatalog,
      );
      warnAffected(config.image, decision.warnings.source.affected);
    }
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: "renderer.advisory_state_unavailable",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

function missingRuntime(error: unknown, id: string): boolean {
  if (
    !(error instanceof DockerCommandExited) ||
    error.exitCode !== 1 ||
    error.stdout.trim() !== ""
  )
    return false;
  const diagnostic = error.message.trim();
  return (
    diagnostic === `Error response from daemon: No such image: ${id}` ||
    diagnostic === `Error: No such image: ${id}`
  );
}

export async function previewRuntimeSelection(
  config: WorkerConfig,
  pinned: string,
): Promise<{
  image: string;
  usePinned?: () => string;
}> {
  const path = config.imageManagerStatePath;
  const canUseCurrent =
    config.keepPreviewRuntimes === false &&
    pinned !== config.image &&
    imageId.test(pinned) &&
    imageId.test(config.image);
  const state = path
    ? await readAdvisoryState(path).catch((error: unknown) => {
        console.warn(
          JSON.stringify({
            event: "preview.advisory_verification_failed",
            runtimeImageId: pinned,
            message: error instanceof Error ? error.message : String(error),
          }),
        );
        return undefined;
      })
    : undefined;
  const checkpoint = state?.securityCatalog;
  if (state && !hasFreshAdvisoryCheckpoint(checkpoint))
    console.warn(
      JSON.stringify({
        event: "preview.advisory_checkpoint_unavailable",
        message:
          "No confirmed fresh signed advisory checkpoint for the pinned Runtime",
        runtimeImageId: pinned,
      }),
    );
  // Only the saved Runtime's own inspect can confirm removal. Errors
  // inspecting its Base or checking advisories never authorize a switch.
  let inspected: Image | undefined;
  if (canUseCurrent) {
    try {
      inspected = await inspect(pinned);
      if (inspected.Id !== pinned)
        throw new Error("Unexpected preview Runtime image ID");
    } catch (error) {
      if (!missingRuntime(error, pinned)) {
        console.warn(
          JSON.stringify({
            event: "preview.advisory_verification_failed",
            runtimeImageId: pinned,
            message: "Could not verify saved preview Runtime",
          }),
        );
        return { image: pinned };
      }
      if ((await inspect(config.image)).Id !== config.image)
        throw new Error("Unexpected current Runtime image ID", {
          cause: error,
        });
      await verifyManagerAdmission(config);
      await warnIfRunningAffectedImage(config);
      console.warn(
        JSON.stringify({
          event: "preview.runtime_missing",
          runtimeImageId: pinned,
          replacementImageId: config.image,
        }),
      );
      // No usePinned retry: the original image was confirmed absent.
      return { image: config.image };
    }
  }
  if (!path || !state) return { image: pinned };
  let originalId = pinned;
  let applicable: Advisory[] = [];
  try {
    if (!checkpoint?.catalog.advisories.length) return { image: pinned };
    const original = await inspectRuntime(pinned, inspected);
    originalId = original.id;
    const recordedSource = originalBase(state, original);
    const source = await runtimeBase(
      original,
      checkpoint,
      recordedSource,
      true,
    );
    const observation = decideReplacement(source, null, checkpoint);
    const { affected, unresolved } = observation.warnings.source;
    applicable = affected;
    if (unresolved.length)
      console.warn(
        JSON.stringify({
          event: "preview.advisory_applicability_unresolved",
          message:
            "Could not evaluate signed advisories for the pinned Runtime",
          runtimeImageId: original.id,
          advisoryIds: unresolved.map((entry) => entry.id),
          cves: [...new Set(unresolved.flatMap((entry) => entry.cves))],
        }),
      );
    const current = state.current;
    if (
      affected.length &&
      !unresolved.length &&
      current?.runtimeImageId === config.image &&
      current.runtimeImageId !== original.id
    ) {
      const mode = { requireCheckpoint: true, preview: true };
      const candidate = recordedBase(current);
      if (
        hasTrustedRuntimeBuildProof(current, candidate) &&
        (process.env.RENDERER_MANAGER_BUILDER !== "true" ||
          current.runtimeBuildProof?.builder === "manager")
      ) {
        const replacement = await inspectRuntime(current.runtimeImageId);
        const target = await runtimeBase(replacement, checkpoint, candidate);
        const latest = await readAdvisoryState(path);
        if (
          replacement.id === current.runtimeImageId &&
          replacement.baseId === current.baseImageId &&
          JSON.stringify(latest.securityCatalog) ===
            JSON.stringify(checkpoint) &&
          JSON.stringify(latest.current) === JSON.stringify(current) &&
          JSON.stringify(originalBase(latest, original)) ===
            JSON.stringify(recordedSource)
        ) {
          const decision = decideReplacement(
            source,
            target,
            latest.securityCatalog,
            mode,
          );
          if (decision.allowed)
            return {
              image: replacement.id,
              usePinned() {
                warnAffected(original.id, applicable);
                return original.id;
              },
            };
          console.warn(
            JSON.stringify({
              event: "preview.runtime_replacement_deferred",
              runtimeImageId: original.id,
              message: decision.reason,
              missingCoverage: decision.missingCoverage,
            }),
          );
        }
      }
    }
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: "preview.advisory_verification_failed",
        message: error instanceof Error ? error.message : String(error),
        runtimeImageId: pinned,
      }),
    );
  }
  warnAffected(originalId, applicable);
  return { image: originalId };
}
