import { readFile } from "node:fs/promises";
import { AppError } from "@latex-renderer/shared";
import { baseRepository } from "../../../deploy/scripts/ghcr-base-publication.mjs";
import { snapshotDateFromRepository } from "../../../deploy/scripts/runtime-image-identity.mjs";
import {
  type Advisory,
  type AdvisoryCatalog,
  advisoryAffects,
  advisoryIsFresh,
  effectiveAdvisories,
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
  baseDigest: string;
};
type AdvisoryState = {
  current?: Runtime | null;
  previous?: Runtime | null;
  securityCatalog?: { catalog: AdvisoryCatalog };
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

async function runtimeBase(reference: string) {
  const runtime = await inspect(reference);
  const baseId =
    runtime.Config?.Labels?.["jp.n624.latex-renderer.base-image-id"];
  if (!imageId.test(runtime.Id) || !baseId || !imageId.test(baseId))
    throw new Error("Preview Runtime has no managed Base identity");
  const base = await inspect(baseId);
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
    ),
  };
}

function affected(
  entries: Advisory[],
  base: Awaited<ReturnType<typeof runtimeBase>>,
  recorded?: Runtime | null,
) {
  // Older Runtimes lack a Base digest label. Use a matching manager record
  // where available, and account for every local registry alias otherwise.
  const matchingRecord =
    recorded?.baseImageId === base.baseId ? recorded : null;
  if (
    !base.digests.length &&
    !matchingRecord &&
    entries.some((entry) => entry.affected.digests)
  )
    throw new Error("Preview Runtime Base has no verified digest provenance");
  const known = [
    ...new Set([
      base.baseId,
      ...base.digests,
      ...(matchingRecord ? [matchingRecord.baseDigest] : []),
    ]),
  ];
  const rangeDigests = matchingRecord
    ? [matchingRecord.baseDigest]
    : base.digests.length
      ? base.digests
      : known;
  return entries.filter((entry) =>
    (entry.affected.digests ? known : rangeDigests).some((digest) =>
      advisoryAffects(entry, { digest, snapshotDate: base.snapshotDate }),
    ),
  );
}

export async function previewRuntimeImage(
  config: WorkerConfig,
  pinned: string,
): Promise<string> {
  const path = config.imageManagerStatePath;
  if (!path) return pinned;
  try {
    const readState = async () =>
      JSON.parse(await readFile(path, "utf8")) as AdvisoryState;
    const state = await readState();
    const catalog = state.securityCatalog?.catalog;
    const entries = effectiveAdvisories(catalog);
    if (!entries.length) return pinned;

    const original = await runtimeBase(pinned);
    const recorded = [state.current, state.previous].find(
      (row) => row?.runtimeImageId === original.id,
    );
    const applicable = affected(entries, original, recorded);
    let selected = original.id;
    if (applicable.length) {
      const current = state.current;
      if (
        !current ||
        current.runtimeImageId !== config.image ||
        current.runtimeImageId === original.id
      )
        throw affectedRuntime();
      const replacement = await runtimeBase(current.runtimeImageId);
      if (
        replacement.id !== current.runtimeImageId ||
        replacement.baseId !== current.baseImageId ||
        !replacement.digests.includes(current.baseDigest) ||
        affected(entries, replacement, current).length
      )
        throw affectedRuntime();
      const coverage = entries.filter(
        (entry) =>
          entry.fixedDigest === current.baseDigest && advisoryIsFresh(entry),
      );
      if (
        !applicable.every((entry) =>
          entry.cves.every((cve) =>
            coverage.some((fix) => fix.cves.includes(cve)),
          ),
        )
      )
        throw affectedRuntime();
      selected = replacement.id;
    }
    // Inspection can wait on Docker while the manager accepts a new catalog.
    if (
      JSON.stringify((await readState()).securityCatalog?.catalog) !==
      JSON.stringify(catalog)
    )
      throw new Error(
        "Preview advisory policy changed during Runtime verification",
      );
    return selected;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      "PREVIEW_RUNTIME_UNVERIFIED",
      "Could not verify the preview Runtime against signed advisories",
      503,
    );
  }
}

function affectedRuntime() {
  return new AppError(
    "PREVIEW_RUNTIME_AFFECTED",
    "The preview Runtime is affected by a security advisory and no verified replacement is available",
    503,
  );
}
