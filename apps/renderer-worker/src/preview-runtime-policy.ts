import { readFile } from "node:fs/promises";
import console from "node:console";
import { baseRepository } from "../../../deploy/scripts/ghcr-base-publication.mjs";
import {
  hasTrustedRuntimeBuildProof,
  snapshotDateFromRepository,
  type RuntimeBuildProof,
} from "../../../deploy/scripts/runtime-image-identity.mjs";
import {
  type AdvisoryCheckpoint,
  affectedImageWarning,
  advisoryPolicy,
  applicableAdvisories,
  advisoryIsFresh,
  effectiveAdvisories,
  evaluateAdvisories,
  hasFreshAdvisoryCheckpoint,
  matchesAdvisoryBase,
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
type Runtime = {
  runtimeImageId: string;
  baseImageId: string;
  baseRef?: string;
  baseDigest: string;
  runtimeBuildProof?: RuntimeBuildProof;
  baseRepoDigests?: string[];
  baseNativeDigests?: string[];
  snapshotDate?: string;
};
type AdvisoryState = {
  current?: Runtime | null;
  previous?: Runtime | null;
  securityCatalog?: AdvisoryCheckpoint;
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

function warnAffected(runtimeImageId: string, entries: ReturnType<typeof applicableAdvisories>) {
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
    if (runtime) warnAffected(config.image, applicableAdvisories(advisoryPolicy(state.securityCatalog), {
      imageId: runtime.baseImageId,
      digest: runtime.baseDigest,
      digests: runtime.baseRepoDigests,
      nativeDigests: runtime.baseNativeDigests,
      snapshotDate: runtime.snapshotDate,
    }, true));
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
  let applicable: ReturnType<typeof applicableAdvisories> = [];
  try {
    const initial = await readAdvisoryState(path);
    const hasAdvisories = Boolean(initial.securityCatalog?.catalog.advisories.length);
    const original = hasAdvisories ? await runtimeBase(pinned, true) : null;
    const state = original
      ? await readAdvisoryState(path).catch(() => ({ ...initial, securityCatalog: undefined }))
      : initial;
    const checkpoint = state.securityCatalog;
    const catalog = advisoryPolicy(checkpoint ?? initial.securityCatalog);
    const fresh = hasFreshAdvisoryCheckpoint(checkpoint);
    if (!fresh) console.warn(JSON.stringify({
      event: "preview.advisory_checkpoint_unavailable",
      message: "No confirmed fresh signed advisory checkpoint for the pinned Runtime",
      runtimeImageId: pinned,
    }));
    if (!original || !catalog?.advisories.length) return { image: pinned };
    originalId = original.id;
    const recorded = [state.current, state.previous].find(
      (row) => row?.runtimeImageId === original.id && row.baseImageId === original.baseId,
    );
    const { affected, unresolved } = evaluateAdvisories(catalog, {
      ref: recorded?.baseRef,
      imageId: original.baseId,
      digest: recorded?.baseDigest,
      digests: [...original.digests, ...(recorded?.baseRepoDigests ?? [])],
      nativeDigests: recorded?.baseNativeDigests,
      snapshotDate: original.snapshotDate ?? recorded?.snapshotDate,
    });
    applicable = affected;
    if (unresolved.length) console.warn(JSON.stringify({
      event: "preview.advisory_applicability_unresolved",
      message: "Could not evaluate signed advisories for the pinned Runtime",
      runtimeImageId: original.id,
      advisoryIds: unresolved.map((entry) => entry.id),
      cves: [...new Set(unresolved.flatMap((entry) => entry.cves))],
    }));
    const current = state.current;
    if (fresh && !unresolved.length && applicable.length && applicable.every((entry) => entry.fixedDigest) &&
        current?.runtimeImageId === config.image &&
        current.runtimeImageId !== original.id && hasTrustedRuntimeBuildProof(current, {
          imageId: current.baseImageId, digest: current.baseDigest,
        })) {
      const replacement = await runtimeBase(current.runtimeImageId);
      const base = {
        ...replacement, ref: current.baseRef, imageId: replacement.baseId, digest: current.baseDigest,
        nativeDigests: current.baseNativeDigests,
      };
      const replacementScope = evaluateAdvisories(catalog, base);
      if (replacement.id === current.runtimeImageId && replacement.baseId === current.baseImageId &&
          replacement.digests.includes(current.baseDigest) &&
          !replacementScope.affected.length && !replacementScope.unresolved.length) {
        const latest = await readAdvisoryState(path);
        const coverage = effectiveAdvisories(catalog).filter((entry) =>
          matchesAdvisoryBase(entry.fixedDigest, base, catalog.platformDigests) && advisoryIsFresh(entry),
        );
        if (hasFreshAdvisoryCheckpoint(latest.securityCatalog) &&
            JSON.stringify(latest.securityCatalog) === JSON.stringify(checkpoint) &&
            latest.current?.runtimeImageId === current.runtimeImageId &&
            latest.current.baseDigest === current.baseDigest &&
            latest.current.baseImageId === current.baseImageId &&
            hasTrustedRuntimeBuildProof(latest.current, {
              imageId: replacement.baseId, digest: current.baseDigest,
            }) &&
            applicable.every((entry) => entry.cves.every((cve) =>
              coverage.some((fix) => fix.cves.includes(cve)),
            ))) return {
          image: replacement.id,
          usePinned() {
            warnAffected(original.id, applicable);
            return original.id;
          },
        };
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
