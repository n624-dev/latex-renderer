import { isDeepStrictEqual } from "node:util";
import { fontEngines } from "@latex-renderer/contracts";
import {
  fontPreparationDetailsSchema,
  fontPreparationViewSchema,
  type FontPreparationResult,
  type FontPreparationView,
} from "@latex-renderer/contracts/font-preparation";
import {
  matchesFontReview,
  maxFontTransferBytes,
} from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import { prepareFonts, type FontPreparationPlan } from "./font-preparation.js";
import { createFontPreparationReferences } from "./font-preparation-references.js";

type Registry = ReturnType<typeof createFontPreparationReferences>;
type Request = Parameters<Registry["confirm"]>[2];
type Boundary = Parameters<typeof prepareFonts>[1];
type Stopped = Extract<FontPreparationResult, { status: "stopped" }>;

function details(
  plan: FontPreparationPlan,
): FontPreparationView["details"] | Stopped["reason"] {
  // Report candidates only cover matching names, not every face in a TTC.
  const selected =
    plan.selectedFaceCount ?? (plan.selected.length ? undefined : 0);
  if (
    selected === undefined ||
    !Number.isSafeInteger(selected) ||
    selected < plan.selected.length ||
    (!plan.selected.length && selected !== 0)
  )
    return "incomplete";
  const batchFaces = plan.files.reduce(
    (sum, file) => sum + file.entry.faces.length,
    selected,
  );
  if (
    plan.selected.length + plan.files.length > 16 ||
    plan.jobBytes > maxFontTransferBytes ||
    batchFaces > 32
  )
    return "load_limit";

  const files = [];
  for (const {
    entry,
    output,
    chargedBytes,
    archive,
    inspection,
  } of plan.files) {
    if (
      inspection &&
      (!isDeepStrictEqual(inspection.output, output) ||
        !isDeepStrictEqual(inspection.original, entry.original) ||
        !matchesFontReview(
          entry,
          inspection.faces,
          fontEngines(inspection.faces),
        ))
    )
      return "incomplete";
    const requested = new Set(
      plan.requests
        .filter((request) => isDeepStrictEqual(request.source, entry.source))
        .map((request) => request.faceIndex),
    );
    if (!requested.size) return "incomplete";
    files.push({
      source: entry.source.source,
      sourceVersion: entry.source.version,
      filename: entry.filename,
      version: entry.version,
      faces: entry.faces.map(({ index, family, style, weight }) => ({
        index,
        family,
        style,
        weight,
        requested: requested.has(index),
      })),
      licenseName: entry.license?.licenseName ?? "-",
      unpack: archive || /\.woff2?$/i.test(entry.filename),
      originalBytes: entry.original.size,
      outputBytes: output.size,
      chargedBytes,
    });
  }
  const parsed = fontPreparationDetailsSchema.safeParse({
    engine: plan.engine,
    outputs: plan.outputs,
    scope: plan.scope,
    thirdPartyRender: plan.thirdParty,
    server: true,
    backup: true,
    restore: true,
    embedPdf: true,
    subsetPdf: true,
    files,
    selectedFiles: plan.selected.length,
    batchFaces,
    jobBytes: plan.jobBytes,
    chargedBytes: plan.charge,
  });
  return parsed.success ? parsed.data : "incomplete";
}

// Both inputs have passed the same strict schema, including key ordering.
// Keep only this extra digest in the existing single-use registry.
function binding({
  expiresAt,
  details,
}: Pick<FontPreparationView, "expiresAt" | "details">) {
  return sha256Hex(JSON.stringify([expiresAt, details]));
}

export function createFontPreparationViews(
  options: Parameters<typeof createFontPreparationReferences>[0],
) {
  const references = createFontPreparationReferences(options);
  async function issue({
    preparationId,
    expiresAt,
    authenticate,
    signal,
    boundary,
  }: Request & {
    preparationId: string;
    expiresAt: number;
    boundary: Boundary;
  }): Promise<FontPreparationView | Stopped> {
    let display: FontPreparationView["details"] | undefined;
    let reason: Stopped["reason"] = "unavailable";
    const receipt = await references.issue({
      preparationId,
      expiresAt,
      authenticate,
      signal,
      async preview(id, operation, owns) {
        const result = await prepareFonts(
          id,
          {
            current() {
              const snapshot = boundary.current();
              if (
                !snapshot ||
                !owns(snapshot.actor) ||
                snapshot.scope !== "private" ||
                (snapshot.deadline !== undefined &&
                  (!Number.isSafeInteger(snapshot.deadline) ||
                    expiresAt > snapshot.deadline))
              )
                return;
              const policy = snapshot.policy ?? "confirm";
              // Automatic preparation could attempt work before returning.
              if (policy === "automatic") return;
              return { ...snapshot, policy };
            },
            claim: (...args) => boundary.claim(...args),
            attempt: (...args) => boundary.attempt(...args),
          },
          operation,
        );
        if (typeof result === "string") {
          if (result === "manual" || result === "cancelled") reason = result;
          return;
        }
        const projected = details(result.plan);
        if (typeof projected === "string") {
          reason = projected;
          return;
        }
        display = projected;
        return {
          ...result,
          binding: binding({ expiresAt, details: projected }),
        };
      },
    });
    if (!receipt || !display)
      return {
        status: "stopped",
        reason: signal.aborted ? "cancelled" : reason,
      };
    return {
      status: "confirmation_required",
      reference: receipt.reference,
      digest: receipt.digest,
      expiresAt: receipt.expiresAt,
      details: display,
    };
  }

  async function confirm(
    value: unknown,
    request: Request,
  ): Promise<FontPreparationResult> {
    // Even a malformed acceptance with a known reference consumes it.
    let reference = "";
    let digest = "";
    let accepted: string | undefined;
    try {
      if (
        value &&
        typeof value === "object" &&
        "reference" in value &&
        typeof value.reference === "string"
      )
        reference = value.reference;
      const parsed = fontPreparationViewSchema.safeParse(value);
      if (parsed.success && parsed.data.reference === reference) {
        accepted = binding(parsed.data);
        digest = parsed.data.digest;
      }
    } catch {
      // Reject without reflecting parser errors or caller data.
    }
    const status = await references.confirm(
      reference,
      digest,
      request,
      accepted,
    );
    switch (status) {
      case "blocked":
        return { status: "stopped", reason: "rejected" };
      case "attempted":
        return { status, publication: "unpublished" };
      case "cancelled":
      case "failed":
        return { status: "unknown", reason: status };
    }
  }
  return {
    issue,
    confirm,
    cancel: (reference: string, authenticate: Request["authenticate"]) =>
      references.cancel(reference, authenticate),
    disconnect: references.disconnect,
    dispose: references.dispose,
  };
}
