import {
  fontIdsSchema,
  fontPreparationScopes,
  fontReportSchema,
  fontSummarySchema,
  jobResponseSchema,
  renderOutputsSchema,
  type RenderApiScope,
  type RenderOutput,
} from "@latex-renderer/contracts";
import {
  fontBlobSchema,
  fontCatalogueEntrySchema,
  fontInspectionSchema,
  type FontBlob,
  type FontCatalogueEntry,
  type FontInspection,
  type FontRights,
  type FontSource,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import {
  localFontDiagnosis,
  type LocalFontEvidence,
} from "./local-font-diagnosis.js";

type Actor = { userId: string; type: string; id: string };
type Policy = "manual" | "confirm" | "automatic";
type Review = {
  entry: FontCatalogueEntry;
  archive: boolean;
  output: FontBlob;
  chargedBytes: number;
  // Offline approvals cover source metadata in addition to the B6 entry.
  reviewSha256?: string;
  // Staging also requires the reviewed full inspection and, for B5, the
  // digest of the exact member name from the approved source record.
  inspection?: FontInspection;
  frameSha256?: string;
  memberSha256?: string;
};

// Trusted local observations for one immutable input and one prospective Job.
export interface FontPreparationSnapshot {
  actor: Actor;
  scopes: ReadonlySet<RenderApiScope>;
  administrator: boolean;
  phase: "preparation" | "running" | "cancelled";
  origin: "document" | "log";
  inputDigest: string;
  runtimeDigest: string;
  enabledSources?: readonly FontSource["source"][];
  policy?: Policy;
  scope: "private" | "shared";
  thirdParty: boolean;
  outputs: RenderOutput[];
  report: ReturnType<typeof fontReportSchema.parse>;
  local: LocalFontEvidence;
  selected: readonly { id: string; output: FontBlob }[];
  selectedFaceCount?: number;
  deadline?: number;
  remainingBytes: number;
  authorizationDigest?: string;
  // Exactly one approved local record for this full pin, otherwise absent.
  reviewed(pin: FontSource): Review | undefined;
}

interface Boundary {
  current(): FontPreparationSnapshot | undefined;
  // Atomic across all handles to this preparation, including failed attempts.
  claim(
    preparationId: string,
    request: { digest: string; userId: string; charge: number },
    current: () => boolean,
  ): boolean | { release(): void; committed?(): boolean };
  attempt(
    plan: FontPreparationPlan,
    signal: AbortSignal,
    stillValid: () => boolean,
  ): Promise<void>;
}

function allowed(s: FontPreparationSnapshot, review: Review) {
  const { entry, archive, output, chargedBytes } = review;
  const license = entry.license;
  if (
    license?.basis !== "review" ||
    typeof archive !== "boolean" ||
    !fontBlobSchema.safeParse(output).success ||
    !Number.isSafeInteger(chargedBytes)
  )
    return false;
  const uses: (keyof FontRights)[] = [
    "server",
    "backup",
    "restore",
    "embedPdf",
    "subsetPdf",
  ];
  if (s.scope === "shared") uses.push("sharedUse", "distributeOriginal");
  else uses.push("privateUse");
  if (s.thirdParty || s.scope === "shared") uses.push("thirdPartyRender");
  if (s.outputs.includes("svg")) uses.push("deliverSvg");
  const unpack = /\.woff2?$/i.test(entry.filename);
  if (archive || unpack) uses.push("unpack");
  if (
    !archive &&
    (entry.source.source === "debian-main" ||
      entry.source.artifact.sha256 !== entry.original.sha256 ||
      entry.source.artifact.size !== entry.original.size)
  )
    return false;
  if (unpack) {
    if (output.sha256 === entry.original.sha256) return false;
  } else if (
    output.sha256 !== entry.original.sha256 ||
    output.size !== entry.original.size
  )
    return false;
  // F1 also charges evidence and metadata. Check the font blobs alone here.
  if (chargedBytes < output.size + (unpack ? entry.original.size : 0))
    return false;
  return uses.every((use) => license.rights[use] === "allow");
}

function authorized(s: FontPreparationSnapshot) {
  const { actor, scopes, scope } = s;
  if (
    !actor.userId ||
    !actor.type ||
    !actor.id ||
    s.phase !== "preparation" ||
    s.origin !== "document" ||
    !fontSummarySchema.shape.scope.safeParse(scope).success ||
    !fontPreparationScopes.every((grant) => scopes.has(grant)) ||
    (scope === "shared" &&
      (typeof s.administrator !== "boolean" ||
        !s.administrator ||
        !scopes.has("render:fonts:share"))) ||
    typeof s.thirdParty !== "boolean" ||
    !renderOutputsSchema.unwrap().safeParse(s.outputs).success ||
    !fontBlobSchema.shape.sha256.safeParse(s.inputDigest).success
  )
    return false;
  return true;
}

export function planFor(preparationId: string, s: FontPreparationSnapshot) {
  const { actor, scope, local, selected, policy = "confirm" } = s;
  if (
    !preparationId ||
    !authorized(s) ||
    !s.enabledSources?.length ||
    (policy !== "confirm" && policy !== "automatic") ||
    !local.runtimeDigest ||
    local.runtimeDigest !== s.runtimeDigest ||
    !jobResponseSchema.shape.runtimeDigest.safeParse(local.runtimeDigest)
      .success ||
    !Number.isSafeInteger(s.remainingBytes) ||
    selected.length > 16 ||
    s.report.items.length > 64 ||
    s.report.candidates.length > 64
  )
    return;

  const parsed = fontReportSchema.safeParse(s.report);
  if (!parsed.success) return;
  const report = parsed.data;
  const ids = new Set(selected.map((file) => file.id));
  if (
    ids.size !== selected.length ||
    !fontIdsSchema.safeParse([...ids]).success ||
    report.candidates.some((c) => c.selected !== ids.has(c.id)) ||
    selected.some(
      (file) =>
        !fontBlobSchema.safeParse(file.output).success ||
        report.candidates.some(
          (c) => c.id === file.id && c.sha256 !== file.output.sha256,
        ),
    )
  )
    return;
  let jobBytes = selected.reduce((sum, file) => sum + file.output.size, 0);
  let charge = 0;
  const diagnosis = localFontDiagnosis(report, local);
  const files = new Map<string, Review>();
  const requests = [];
  for (const [index, finding] of diagnosis.items.entries()) {
    if (finding.state === "available") continue;
    const choice = finding.guidance;
    const evidence = local.requests?.get(index);
    const item = report.items[index];
    if (
      choice?.action !== "acquire" ||
      !item?.name ||
      evidence?.catalogue?.complete !== true ||
      /[\\#{}%$^~*\p{Cc}]|:\/\//u.test(item.name)
    )
      return;
    const parsedEntry = fontCatalogueEntrySchema.safeParse(choice.entry);
    if (!parsedEntry.success) return;
    const entry = parsedEntry.data;
    // A document can never supply a Fontsource operation grant.
    if (
      entry.source.source === "fontsource" ||
      !s.enabledSources.includes(entry.source.source)
    )
      return;
    // A different artifact for the same item and version is a conflict.
    const key = JSON.stringify([
      entry.source.source,
      entry.source.itemId,
      entry.source.version,
    ]);
    let file = files.get(key);
    if (!file) {
      if (selected.length + files.size >= 16) return;
      const review = s.reviewed(structuredClone(entry.source));
      if (!review) return;
      const approved = fontCatalogueEntrySchema.safeParse(review.entry);
      if (!approved.success || !allowed(s, review)) return;
      const inspection = fontInspectionSchema
        .optional()
        .safeParse(review.inspection);
      const member = fontBlobSchema.shape.sha256
        .optional()
        .safeParse(review.memberSha256);
      const digest = fontBlobSchema.shape.sha256
        .optional()
        .safeParse(review.reviewSha256);
      const frame = fontBlobSchema.shape.sha256
        .optional()
        .safeParse(review.frameSha256);
      if (
        !inspection.success ||
        !member.success ||
        !digest.success ||
        !frame.success
      )
        return;
      file = {
        entry: approved.data,
        archive: review.archive,
        output: fontBlobSchema.parse(review.output),
        chargedBytes: review.chargedBytes,
        ...(digest.data && { reviewSha256: digest.data }),
        ...(inspection.data && { inspection: inspection.data }),
        ...(frame.data && { frameSha256: frame.data }),
        ...(member.data && { memberSha256: member.data }),
      };
      jobBytes += file.output.size;
      charge += file.chargedBytes;
      if (
        jobBytes > 64 * 1024 ** 2 ||
        !Number.isSafeInteger(charge) ||
        charge > s.remainingBytes
      )
        return;
      files.set(key, file);
    }
    if (JSON.stringify(file.entry) !== JSON.stringify(entry)) return;
    requests.push({
      index,
      requestDigest: sha256Hex(JSON.stringify(item)),
      source: entry.source,
      faceIndex: choice.faceIndex,
      constraint: evidence.face,
    });
  }
  if (!files.size) return;
  return structuredClone({
    preparationId,
    actor: { userId: actor.userId, type: actor.type, id: actor.id },
    ...(s.authorizationDigest && {
      authorizationDigest: s.authorizationDigest,
    }),
    policy,
    inputDigest: s.inputDigest,
    engine: report.engine,
    runtimeDigest: local.runtimeDigest,
    scope,
    thirdParty: s.thirdParty,
    outputs: s.outputs,
    selected,
    ...(s.selectedFaceCount !== undefined && {
      selectedFaceCount: s.selectedFaceCount,
    }),
    requests,
    files: [...files.values()],
    jobBytes,
    charge,
  });
}

export type FontPreparationPlan = NonNullable<ReturnType<typeof planFor>>;
export const fontPreparationDigest = (plan: FontPreparationPlan) =>
  sha256Hex(JSON.stringify(plan));
type Result = "blocked" | "cancelled" | "failed" | "attempted";

// The confirmation capability stays local. The digest alone cannot authorize a call.
export async function prepareFonts(
  preparationId: string,
  boundary: Boundary,
  signal: AbortSignal,
) {
  const cancelled = () => signal.aborted;
  if (cancelled()) return "cancelled" as const;
  const initial = boundary.current();
  if (!initial) return "blocked" as const;
  if (initial.policy === "manual") return "manual" as const;
  const preview = planFor(preparationId, initial);
  if (!preview) return "blocked" as const;
  const digest = fontPreparationDigest(preview);
  const owner = { ...preview.actor };
  let consumed = false;
  const confirm = async (actor: Actor, accepted: string): Promise<Result> => {
    if (consumed) return "blocked";
    consumed = true;
    if (cancelled()) return "cancelled";
    if (
      accepted !== digest ||
      actor.userId !== owner.userId ||
      actor.type !== owner.type ||
      actor.id !== owner.id
    )
      return "blocked";
    function refresh() {
      if (cancelled()) return;
      const snapshot = boundary.current();
      const fresh = snapshot && planFor(preparationId, snapshot);
      if (fresh && fontPreparationDigest(fresh) === digest && !cancelled())
        return fresh;
    }
    try {
      if (fontPreparationDigest(preview) !== digest) return "blocked";
      const fresh = refresh();
      if (!fresh) return cancelled() ? "cancelled" : "blocked";
      const valid = () =>
        fontPreparationDigest(fresh) === digest && !!refresh();
      const claim = boundary.claim(
        preparationId,
        { digest, userId: owner.userId, charge: fresh.charge },
        valid,
      );
      if (!claim) return cancelled() ? "cancelled" : "blocked";
      try {
        if (!valid()) return cancelled() ? "cancelled" : "blocked";
        await boundary.attempt(fresh, signal, valid);
        if (typeof claim === "object" && claim.committed?.())
          return "attempted";
        return cancelled() ? "cancelled" : valid() ? "attempted" : "failed";
      } finally {
        if (typeof claim === "object") claim.release();
      }
    } catch {
      return cancelled() ? "cancelled" : "failed";
    }
  };
  if (cancelled()) return "cancelled" as const;
  if (preview.policy === "automatic") return confirm(owner, digest);
  return { plan: preview, digest, confirm };
}
