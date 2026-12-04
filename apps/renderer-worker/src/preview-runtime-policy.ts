import { readFile } from "node:fs/promises";
import console from "node:console";
import { baseRepository } from "../../../deploy/scripts/ghcr-base-publication.mjs";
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
  decideReplacement,
  hasFreshAdvisoryCheckpoint,
} from "../../../deploy/scripts/security-advisories.mjs";
import type { WorkerConfig } from "./config.js";
import { runDocker } from "./docker.js";

const imageId = /^sha256:[a-f0-9]{64}$/;
const basePrefix = `${baseRepository}@`;
type Image = {
  Id: string;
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
      id: runtime.Id, baseId, digests: [],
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
  return {
    ref: saved?.baseRef, imageId: original.baseId, digest: saved?.baseDigest,
    digests: [...new Set([...original.digests, ...records.flatMap((row) => [
      row.baseDigest, ...(row.baseRepoDigests ?? []),
    ])])],
    nativeDigests: saved?.baseNativeDigests,
    snapshotDate: original.snapshotDate ?? saved?.snapshotDate,
    securityUpdate: { cves: [...new Set(records.flatMap((row) => row.securityUpdate?.cves ?? []))] },
  };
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
    const observation = decideReplacement(source, null, checkpoint);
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
          const decision = decideReplacement(originalBase(latest, original), {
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
