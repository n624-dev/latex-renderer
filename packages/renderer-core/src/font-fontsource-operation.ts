import { fontEngines } from "@latex-renderer/contracts";
import {
  fontInspectionSchema,
  fontsourceGrantSchema,
  fontsourceResponseSchema,
  type FontInspection,
  type ReviewedFontRecord,
} from "@latex-renderer/contracts/font-supply";
import {
  bindInspectedFontsource,
  checkFontsourcePin,
  requireFontsourceContinuity,
  FontUpdates,
  type RendererDatabase,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { fontsourceReview } from "./font-fontsource.js";

type Review = NonNullable<ReturnType<typeof fontsourceReview>>;
type Grant = ReturnType<typeof fontsourceGrantSchema.parse>;

// Inject only from the operation owner. current authenticates the claim,
// selection and review independently of the bytes and B6 actor decision.
export interface FontsourceOperation {
  db: RendererDatabase;
  review: Uint8Array;
  now(): number;
  current(): Grant | undefined;
  // Bind to inspectFontSupplyIsolated after restricted Worker admission.
  inspect(
    supply: Pick<ReviewedFontRecord, "entry" | "member" | "output">,
    bytes: Buffer,
    signal: AbortSignal,
  ): Promise<{
    inspection: FontInspection;
    bytes: Buffer;
    originalBytes: Buffer;
    optionsBytes: Buffer | null;
  }>;
}

function requireEvidence(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid Fontsource evidence");
}

function verifyResponse(bytes: Buffer, review: Review) {
  const { api, selection } = review.metadata;
  requireEvidence(
    bytes.length === api.responseSize &&
      bytes.length <= 256 * 1024 &&
      sha256Hex(bytes) === api.responseSha256,
  );
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  let fields = 0;
  const value: unknown = JSON.parse(text, (key: string, item: unknown) => {
    requireEvidence(
      ++fields <= 8192 &&
        key.length <= 96 &&
        (typeof item !== "string" || item.length <= 512),
    );
    return item;
  });
  // Reject duplicate keys and alternate encodings before schema traversal.
  requireEvidence(JSON.stringify(value) === text);
  const data = fontsourceResponseSchema.parse(value);
  const { subset, style, weight, variable } = selection;
  const format = review.record.path.endsWith(".woff2") ? "woff2" : "woff";
  const variant = data.variants[String(weight)]?.[style]?.[subset];
  requireEvidence(
    data.id === api.id &&
      data.family === api.family &&
      data.version === review.record.entry.version &&
      data.npmVersion === api.version &&
      data.variable === variable &&
      data.subsets.filter((s) => s === subset).length === 1 &&
      data.weights.filter((w) => w === weight).length === 1 &&
      data.styles.filter((s) => s === style).length === 1 &&
      variant?.url[format] ===
        "https://cdn.jsdelivr.net/npm/" + review.record.path,
  );
}

function permitted(
  db: RendererDatabase,
  grant: Grant,
  row: ReviewedFontRecord,
) {
  switch (grant.trigger) {
    case "admin-selection": {
      const actor = db.users.get(grant.adminId);
      return (
        actor?.status === "active" &&
        actor.security_version === grant.securityVersion &&
        (actor.role === "admin" || actor.role === "owner")
      );
    }
    case "enabled-update":
      return (
        db.users.activeExists(grant.ownerId) &&
        new FontUpdates(db.raw).permitsFontsourceUpdate(
          grant.operationId,
          grant.ownerId,
          row.entry.source,
        )
      );
    case "pack-build":
      return row.entry.license?.rights.redistributeInPack === "allow";
  }
}

export function beginFontsource(
  row: ReviewedFontRecord,
  operation: FontsourceOperation,
) {
  const { db } = operation;
  const generation = requireFontsourceContinuity(db.raw);
  const grant = fontsourceGrantSchema.parse(operation.current());
  const review = fontsourceReview(
    operation.review,
    grant.reviewSha256,
    operation.now(),
  );
  requireEvidence(
    review &&
      JSON.stringify(review.record) === JSON.stringify(row) &&
      typeof operation.inspect === "function" &&
      Object.is(db.readOnly, false) &&
      !db.raw.isTransaction,
  );
  const { api, selection } = review.metadata;
  const { entry, member, output, path } = review.record;
  let verified = false;
  const current = () => {
    try {
      const now = operation.now();
      if (
        !Number.isSafeInteger(now) ||
        now < review.observedAt ||
        now >= review.expiresAt ||
        JSON.stringify(fontsourceGrantSchema.parse(operation.current())) !==
          JSON.stringify(grant) ||
        !permitted(db, grant, review.record) ||
        requireFontsourceContinuity(db.raw) !== generation
      )
        return false;
      checkFontsourcePin(db.raw, path, entry.original);
      return true;
    } catch {
      return false;
    }
  };
  requireEvidence(current());
  return {
    current,
    get verified() {
      return verified;
    },
    api: {
      url: new URL("https://api.fontsource.org/v1/fonts/" + api.id),
      expected: { size: api.responseSize, sha256: api.responseSha256 },
    },
    verifyResponse(bytes: Buffer) {
      verifyResponse(bytes, review);
      verified = true;
    },
    async inspectAndBind(
      bytes: Buffer,
      signal: AbortSignal,
      authorized: () => boolean,
    ) {
      requireEvidence(
        verified &&
          authorized() &&
          !signal.aborted &&
          bytes.length === entry.original.size &&
          sha256Hex(bytes) === entry.original.sha256,
      );
      verified = false;
      const result = await operation.inspect(
        structuredClone({ entry, member, output }),
        Buffer.from(bytes),
        signal,
      );
      const inspection = fontInspectionSchema.parse(result.inspection);
      const [face] = inspection.faces;
      const [expected] = entry.faces;
      const engines = fontEngines(inspection.faces);
      const axis = face?.axes?.find((a) => a.tag === "wght");
      const unpack = inspection.unpack;
      requireEvidence(
        Buffer.isBuffer(result.originalBytes) &&
          result.originalBytes.equals(bytes) &&
          Buffer.isBuffer(result.bytes) &&
          result.bytes.length === output.size &&
          sha256Hex(result.bytes) === output.sha256 &&
          inspection.output.sha256 === output.sha256 &&
          inspection.output.size === output.size &&
          inspection.original.sha256 === entry.original.sha256 &&
          inspection.original.size === entry.original.size &&
          unpack &&
          path.endsWith("." + unpack.format) &&
          Buffer.isBuffer(result.optionsBytes) &&
          result.optionsBytes.length === unpack.options.size &&
          sha256Hex(result.optionsBytes) === unpack.options.sha256 &&
          inspection.faces.length === 1 &&
          face &&
          expected &&
          face.family === expected.family &&
          face.postScriptName === expected.postScriptName &&
          face.style === expected.style &&
          face.weight === selection.weight &&
          face.slant ===
            (selection.style === "normal" ? "upright" : "italic") &&
          face.variable === selection.variable &&
          (!selection.variable ||
            (axis &&
              axis.default === selection.weight &&
              selection.weightRange !== null &&
              axis.min === selection.weightRange[0] &&
              axis.max === selection.weightRange[1])) &&
          engines &&
          engines.length === entry.engines.length &&
          entry.engines.every((e) => engines.includes(e)),
      );
      const outputBytes = Buffer.from(result.bytes);
      const optionsBytes = Buffer.from(result.optionsBytes);
      bindInspectedFontsource(
        db.raw,
        path,
        entry.original,
        grant.reviewSha256,
        () => authorized() && !signal.aborted,
      );
      return {
        origin: {
          source: "fontsource",
          publisher: "unsigned",
          path,
          reviewSha256: grant.reviewSha256,
        } as const,
        inspection,
        outputBytes,
        optionsBytes,
      };
    },
  };
}
