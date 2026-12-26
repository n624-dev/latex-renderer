import { open } from "node:fs/promises";
import { join } from "node:path";
import {
  DOCUMENT_CHECKER_VERSION,
  documentProbeSchema,
  taggedJapaneseProfile,
  taggedJapaneseProfileId,
  type AuthoringProfile,
  type DocumentProbe,
  type RenderEngine,
} from "@latex-renderer/contracts";
import { getAuthoringGuide } from "@latex-renderer/contracts/authoring-guide";
import {
  assertRenderAvailable,
  documentProbeFingerprint,
  type ProjectActor,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  AppError,
  nowIso,
  sha256Hex,
  type ResourceLimits,
} from "@latex-renderer/shared";
import {
  documentProbeEvidence,
  DocumentRequirementInventory,
  requirementsFingerprint,
  type DocumentRequirement,
} from "./document-requirements.js";
import { staticEntrypointRequirements } from "./entrypoint-requirements.js";
import type { RendererEnvironment } from "./environment.js";
import type { RendererSavedSources } from "./saved-sources.js";

export async function rendererCapabilities(
  environment: RendererEnvironment,
  serverVersion: string,
  attachmentImport: boolean,
  zipLimits?: Pick<ResourceLimits, "maxZipEntries" | "maxExtractedBytes">,
) {
  const capabilities = await environment.verifiedCapabilities();
  return {
    capabilities: {
      ...capabilities,
      sourceLimits: {
        ...capabilities.sourceLimits,
        ...(zipLimits && {
          maxZipEntries: zipLimits.maxZipEntries,
          maxExtractedBytes: zipLimits.maxExtractedBytes,
        }),
      },
      serverVersion,
      contractVersion: 2 as const,
      attachmentImport,
      guideVersion: (await getAuthoringGuide("overview")).version,
    },
  };
}

export class RendererDocumentEnvironment {
  constructor(
    private readonly database: RendererDatabase,
    private readonly environmentRoot: string,
    private readonly rendererVersion: string,
    private readonly environment: RendererEnvironment,
    private readonly savedSources: () => RendererSavedSources,
  ) {}

  async listAuthoringProfiles() {
    return { profiles: [await this.taggedJapaneseProfile()] };
  }

  private async taggedJapaneseProfile() {
    const fixtureSha256 = sha256Hex(
      (await getAuthoringGuide("japanese-tagged")).body,
    );
    const runtimeDigest = this.environment.capabilities().runtimeDigest;
    let verified = false;
    if (runtimeDigest !== null) {
      try {
        const file = await open(
          join(this.environmentRoot, "authoring-profiles.json"),
          "r",
        );
        try {
          const info = await file.stat();
          if (info.isFile() && info.size <= 4096) {
            const bytes = Buffer.alloc(info.size);
            if ((await file.read(bytes)).bytesRead === info.size) {
              const value = JSON.parse(bytes.toString("utf8")) as {
                schemaVersion?: number;
                runtimeImage?: string;
                profile?: string;
                fixtureSha256?: string;
                machineChecks?: unknown;
              } | null;
              verified =
                value?.schemaVersion === 1 &&
                value.runtimeImage === this.rendererVersion &&
                value.profile === taggedJapaneseProfileId &&
                value.fixtureSha256 === fixtureSha256 &&
                Array.isArray(value.machineChecks) &&
                ["pdf-structure", "tagged", "japanese-text"].every((check) =>
                  (value.machineChecks as unknown[]).includes(check),
                );
            }
          }
        } finally {
          await file.close();
        }
      } catch {
        // Missing or stale evidence leaves this profile unavailable.
      }
    }
    return {
      ...taggedJapaneseProfile,
      runtimeDigest,
      fixtureSha256,
      state: verified
        ? ("verified_tagged_fixture" as const)
        : ("not_checked" as const),
      guideTopic: "accessibility",
      templateTopic: "japanese-tagged",
      readingOrder: "not_checked" as const,
      pdfUa: "not_checked" as const,
    };
  }

  async documentRequirements(
    actor: ProjectActor,
    engine: RenderEngine,
    requirements: readonly DocumentRequirement[],
    revision?: {
      projectId: string;
      revisionId: string;
      inspectEntrypoint?: boolean | undefined;
    },
    authoringProfile?: AuthoringProfile,
  ) {
    const saved =
      revision === undefined
        ? null
        : this.savedSources().revisionSource(
            actor,
            revision.projectId,
            revision.revisionId,
          );
    const profile =
      authoringProfile ??
      this.database.projects.authoringProfile(
        saved?.revision.revisionId ?? null,
      );
    const entrypoint =
      saved && (revision?.inspectEntrypoint || profile)
        ? await this.savedSources().getProjectRevisionFile(
            actor,
            saved.revision.projectId,
            saved.revision.revisionId,
            saved.entrypoint,
          )
        : null;
    const sourceCandidates = entrypoint && {
      path: entrypoint.path,
      sha256: entrypoint.sha256,
      coverage: "literal_entrypoint_declarations" as const,
      ...staticEntrypointRequirements(
        entrypoint.text,
        entrypoint.nextOffset !== null,
      ),
    };
    const capabilities = await this.environment.verifiedCapabilities();
    const inventory = await (this.requirementInventory ??=
      new DocumentRequirementInventory(
        this.environmentRoot,
        this.rendererVersion,
      )).check(requirements);
    const profileAssessment =
      profile &&
      (await this.assessProfile(
        engine,
        [...requirements, ...(sourceCandidates?.items ?? [])],
        saved &&
          entrypoint?.nextOffset === null &&
          this.database.sources.paths(saved.source).length === 1
          ? entrypoint.sha256
          : undefined,
        saved?.engine,
      ));
    return {
      version: 1 as const,
      checkerVersion: DOCUMENT_CHECKER_VERSION,
      runtimeDigest: capabilities.runtimeDigest,
      engine,
      engineState: capabilities.engineOutputs?.some(
        (item) => item.engine === engine && item.pdf,
      )
        ? ("verified" as const)
        : ("not_checked" as const),
      inventoryVersion: inventory.inventoryVersion,
      requirementFingerprint: requirementsFingerprint({
        engine,
        requirements,
        saved: saved?.revision ?? null,
        inspectEntrypoint: revision?.inspectEntrypoint === true,
        ...(profile && { authoringProfile: profile }),
      }),
      revision: saved?.revision ?? null,
      sourceCandidates: revision?.inspectEntrypoint ? sourceCandidates : null,
      ...(profileAssessment && { profileAssessment }),
      items: inventory.items,
    };
  }

  private async assessProfile(
    engine: RenderEngine,
    requirements: readonly DocumentRequirement[],
    entrypointSha256: string | undefined,
    savedEngine: RenderEngine | undefined,
  ) {
    const profile = await this.taggedJapaneseProfile();
    const incompatible = new Set<string>();
    if (
      engine !== taggedJapaneseProfile.engine ||
      (savedEngine && savedEngine !== engine)
    )
      incompatible.add(
        "The profile requires LuaLaTeX for both the check and the saved revision.",
      );
    for (const item of requirements) {
      if (
        item.kind === "class" &&
        item.name !== taggedJapaneseProfile.documentClass
      )
        incompatible.add(
          `Class ${item.name} is outside the profile. Review layout and content before changing classes.`,
        );
    }
    const reasons = new Set(incompatible);
    for (const item of requirements) {
      if (
        item.kind === "package" &&
        !taggedJapaneseProfile.packages.some((name) => name === item.name)
      )
        reasons.add(
          `Package ${item.name} is outside the tested fixture. Review its effect before replacing it.`,
        );
    }
    if (profile.state !== "verified_tagged_fixture")
      reasons.add("Matching Runtime fixture evidence is unavailable.");
    if (entrypointSha256 !== profile.fixtureSha256)
      reasons.add(
        "Compatibility evidence covers the exact single-file fixture.",
      );
    return {
      id: taggedJapaneseProfileId,
      state: incompatible.size
        ? ("unsupported" as const)
        : reasons.size
          ? ("not_checked" as const)
          : ("fixture_match" as const),
      reasons: [...reasons],
      ordinaryPdf: "not_checked" as const,
    };
  }

  documentProbe(userId: string, input: DocumentProbe) {
    assertRenderAvailable(this.database);
    const probe = documentProbeSchema.parse(input);
    const runtimeDigest = this.environment.runtimeDigest();
    if (runtimeDigest === null)
      throw new AppError(
        "DOCUMENT_PROBE_RUNTIME_UNVERIFIED",
        "The active Runtime is not pinned",
        503,
      );
    const context = {
      checkerVersion: DOCUMENT_CHECKER_VERSION,
      runtimeDigest,
      input: probe,
      scope: "isolated_synthetic_document" as const,
    };
    try {
      const result = this.database.transaction(() =>
        this.database.documentProbes.request(
          userId,
          this.rendererVersion,
          probe,
          nowIso(),
        ),
      );
      const evidence = documentProbeEvidence(result, probe);
      return {
        ...context,
        probeId: result.id,
        requestFingerprint: result.fingerprint,
        state: result.status,
        code:
          evidence.outcome === "compiled"
            ? "DOCUMENT_PROBE_COMPILED"
            : evidence.outcome === "load_failed"
              ? "DOCUMENT_PROBE_DID_NOT_COMPILE"
              : result.result_code,
        evidence,
        expiresAt: result.expires_at,
      };
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "DOCUMENT_PROBE_BUSY")
        throw error;
      return {
        ...context,
        probeId: null,
        requestFingerprint: documentProbeFingerprint(
          this.rendererVersion,
          probe,
        ),
        state: "not_checked" as const,
        code: error.code,
        evidence: documentProbeEvidence(
          { status: "failed", result_code: error.code },
          probe,
        ),
        expiresAt: null,
      };
    }
  }

  private requirementInventory?: DocumentRequirementInventory;
}
