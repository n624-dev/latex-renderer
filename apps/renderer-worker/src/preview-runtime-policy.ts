import { readFile } from "node:fs/promises";
import { get } from "node:http";
import console from "node:console";
import { baseRepository, registryClient } from "../../../deploy/scripts/ghcr-base-publication.mjs";
import { nativeManifestFromDocker, resolveBaseNativeIdentity } from "../../../deploy/scripts/base-native-identity.mjs";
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
import { readDockerBaseMetadata, runDocker } from "./docker.js";

const imageId = /^sha256:[a-f0-9]{64}$/;
const basePrefix = `${baseRepository}@`;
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

async function runtimeBase(reference: string, allowMissingBase = false) {
  const runtime = await inspect(reference);
  const runtimeLabels = runtime.Config?.Labels;
  const baseId = runtimeLabels?.["jp.n624.latex-renderer.base-image-id"];
  if (!imageId.test(runtime.Id) || (imageId.test(reference) && runtime.Id !== reference) ||
      !baseId || !imageId.test(baseId))
    throw new Error("Preview Runtime has no managed Base identity");
  let base: Image;
  try {
    base = await inspect(baseId);
  } catch (error) {
    // A pinned Runtime can outlive its Base. Its managed label still identifies
    // the Base image ID. It can be the signed index itself or a bound identity.
    if (!allowMissingBase ||
        runtimeLabels["jp.n624.latex-renderer.runtime-kind"] !== "managed-local-v1") throw error;
    return {
      id: runtime.Id, baseId, digests: [] as string[],
      snapshotDate: snapshotDateFromRepository(
        runtimeLabels["jp.n624.latex-renderer.texlive.repository"],
      ),
    };
  }
  const labels = base.Config?.Labels;
  if (
    base.Id !== baseId ||
    labels?.["jp.n624.latex-renderer.base-kind"] !== "texlive-only-v1"
  )
    throw new Error("Preview Runtime Base could not be verified");
  const digests = (base.RepoDigests ?? [])
    .filter((ref) => ref.startsWith(basePrefix))
    .map((ref) => ref.slice(basePrefix.length))
    .filter((digest) => imageId.test(digest));
  return {
    id: runtime.Id,
    baseId,
    digests,
    base,
    snapshotDate: snapshotDateFromRepository(
      labels["jp.n624.latex-renderer.texlive.repository"],
    ) ?? snapshotDateFromRepository(runtimeLabels["jp.n624.latex-renderer.texlive.repository"]),
  };
}

async function readAdvisoryState(path: string): Promise<AdvisoryState> {
  return JSON.parse(await readFile(path, "utf8")) as AdvisoryState;
}

function recordedBase(record: BaseRecord) {
  return {
    ref: record.baseRef, imageId: record.baseImageId, digest: record.baseDigest,
    digests: record.baseRepoDigests, nativeDigests: record.baseNativeDigests,
    snapshotDate: record.snapshotDate, securityUpdate: record.securityUpdate,
  };
}

function originalBase(state: AdvisoryState, original: Awaited<ReturnType<typeof runtimeBase>>): BaseIdentity {
  const active = [state.current, state.previous].filter((row): row is Runtime => row?.baseImageId === original.baseId);
  const retired = Object.values(state.retiredBases?.[original.baseId] ?? {});
  const records = [...active, ...retired];
  const saved = active.find((row) => row.runtimeImageId === original.id) ??
    records.find((row) => row.baseNativeDigests?.length === 2) ?? records[0];
  const digest = saved?.baseDigest ?? original.digests[0] ?? (original.base ? original.baseId : undefined);
  const ref = saved?.baseRef ?? (original.digests[0] ? `${basePrefix}${digest}` : digest);
  return {
    ref, imageId: original.baseId, digest,
    digests: [...new Set([...original.digests, ...records.flatMap((row) => [
      row.baseDigest, ...(row.baseRepoDigests ?? []),
    ])])],
    nativeDigests: saved?.baseNativeDigests ??
      (original.base && ref === original.baseId ? [original.baseId] : undefined),
    snapshotDate: original.snapshotDate ?? saved?.snapshotDate,
    securityUpdate: { cves: [...new Set(records.flatMap((row) => row.securityUpdate?.cves ?? []))] },
  };
}

async function inspectNativeManifest(ref: string, digest: string, arch: string, signal: AbortSignal) {
  const host = process.env.DOCKER_HOST;
  if (!host?.startsWith("unix:///") || process.env.DOCKER_CONTEXT) return null;
  return new Promise<string | null>((resolve, reject) => {
    const request = get({
      socketPath: host.slice("unix://".length),
      path: `/v1.48/images/${encodeURIComponent(ref)}/json?manifests=true`,
      signal,
    }, (response) => {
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
        if (body.length > 2 * 1024 * 1024) request.destroy(new Error("Docker response exceeds limit"));
      });
      response.on("end", () => {
        try {
          resolve(nativeManifestFromDocker(JSON.parse(body), ref, digest, arch));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
    request.on("error", reject);
  });
}

function warnAffected(runtimeImageId: string, entries: Advisory[]) {
  const warning = affectedImageWarning(entries);
  if (warning) console.warn(JSON.stringify({
    event: "renderer.running_affected_image", runtimeImageId, ...warning,
  }));
}

export async function warnIfRunningAffectedImage(config: WorkerConfig): Promise<void> {
  if (!config.imageManagerStatePath) return;
  try {
    const state = await readAdvisoryState(config.imageManagerStatePath);
    const runtime = [state.current, state.previous].find((row) => row?.runtimeImageId === config.image);
    if (runtime) {
      const decision = decideReplacement(recordedBase(runtime), null, state.securityCatalog);
      warnAffected(config.image, decision.warnings.source.affected);
    }
  } catch (error) {
    console.warn(JSON.stringify({
      event: "renderer.advisory_state_unavailable",
      message: error instanceof Error ? error.message : String(error),
    }));
  }
}

export async function previewRuntimeSelection(config: WorkerConfig, pinned: string): Promise<{
  image: string;
  usePinned?: () => string;
}> {
  const path = config.imageManagerStatePath;
  if (!path) return { image: pinned };
  let originalId = pinned;
  let applicable: Advisory[] = [];
  try {
    const state = await readAdvisoryState(path);
    const checkpoint = state.securityCatalog;
    if (!hasFreshAdvisoryCheckpoint(checkpoint)) console.warn(JSON.stringify({
      event: "preview.advisory_checkpoint_unavailable",
      message: "No confirmed fresh signed advisory checkpoint for the pinned Runtime",
      runtimeImageId: pinned,
    }));
    if (!checkpoint?.catalog.advisories.length) return { image: pinned };
    const original = await runtimeBase(pinned, true);
    originalId = original.id;
    const source = originalBase(state, original);
    let observation = decideReplacement(source, null, checkpoint);
    if (observation.unresolved.length && original.base) {
      const signal = AbortSignal.timeout(2_000);
      const inspected = { ...source, os: original.base.Os, architecture: original.base.Architecture };
      await resolveBaseNativeIdentity(inspected, {
        catalog: advisoryPolicy(checkpoint),
        arch: process.arch === "x64" ? "amd64" : process.arch,
        registry: registryClient({ fetchImpl: (url, init) => fetch(url, { ...init, signal }) }),
        inspectManifest: (ref, digest, arch) => inspectNativeManifest(ref, digest, arch, signal),
        metadataTimeoutMs: 15_000,
        readMetadata: readDockerBaseMetadata,
      });
      source.nativeDigests = inspected.nativeDigests;
      observation = decideReplacement(source, null, checkpoint);
    }
    const { affected, unresolved } = observation.warnings.source;
    applicable = affected;
    if (unresolved.length) console.warn(JSON.stringify({
      event: "preview.advisory_applicability_unresolved",
      message: "Could not evaluate signed advisories for the pinned Runtime",
      runtimeImageId: original.id,
      advisoryIds: unresolved.map((entry) => entry.id),
      cves: [...new Set(unresolved.flatMap((entry) => entry.cves))],
    }));
    const current = state.current;
    if (affected.length && !unresolved.length && current?.runtimeImageId === config.image &&
        current.runtimeImageId !== original.id) {
      const mode = { requireCheckpoint: true, preview: true };
      const candidate = recordedBase(current);
      if (hasTrustedRuntimeBuildProof(current, candidate)) {
        const replacement = await runtimeBase(current.runtimeImageId);
        const latest = await readAdvisoryState(path);
        if (replacement.id === current.runtimeImageId && replacement.baseId === current.baseImageId &&
            replacement.digests.includes(current.baseDigest) &&
            JSON.stringify(latest.securityCatalog) === JSON.stringify(checkpoint) &&
            JSON.stringify(latest.current) === JSON.stringify(current)) {
          const latestSource = originalBase(latest, original);
          if (latestSource.digest === source.digest && source.nativeDigests?.length === 2)
            latestSource.nativeDigests = source.nativeDigests;
          const decision = decideReplacement(latestSource, {
            ...candidate, snapshotDate: replacement.snapshotDate ?? current.snapshotDate,
          }, latest.securityCatalog, mode);
          if (decision.allowed) return {
            image: replacement.id,
            usePinned() {
              warnAffected(original.id, applicable);
              return original.id;
            },
          };
          console.warn(JSON.stringify({
            event: "preview.runtime_replacement_deferred", runtimeImageId: original.id,
            message: decision.reason, missingCoverage: decision.missingCoverage,
          }));
        }
      }
    }
  } catch (error) {
    console.warn(JSON.stringify({
      event: "preview.advisory_verification_failed",
      message: error instanceof Error ? error.message : String(error),
      runtimeImageId: pinned,
    }));
  }
  warnAffected(originalId, applicable);
  return { image: originalId };
}
