import { z } from "zod";
import { releaseMetadataSchema } from "./font-source-metadata.js";
import {
  adminMutationReasonSchema,
  fontDetailSchema,
  fontIdSchema,
  fontPackManifestSchema,
  fontSummarySchema,
  isFontFilename,
  jobResponseSchema,
  maxFontFilenameBytes,
  renderEngineSchema,
} from "./index.js";

const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const version = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.+_:~-]{0,127}$/);
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const runtimeDigest = jobResponseSchema.shape.runtimeDigest.unwrap().unwrap();
const engine = renderEngineSchema.extract(["lualatex", "xelatex"]);
function boundedLabel(limit: number) {
  return z
    .string()
    .min(1)
    .max(limit)
    .refine((s) => s.trim().length > 0 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s));
}
const label = boundedLabel(256);

const { sha256, size } = fontPackManifestSchema.shape.files.element.shape;
export const fontBlobSchema = z.strictObject({ sha256, size });
export type FontBlob = z.infer<typeof fontBlobSchema>;
const tool = z.strictObject({ name: id, version });

// Each archive member has its own reviewed itemId, even in a shared artifact.
export const fontSourceSchema = z
  .strictObject({
    source: z.enum([
      "google-fonts",
      "debian-main",
      "github-releases",
      "fontsource",
    ]),
    itemId: id,
    version,
    artifact: fontBlobSchema,
  })
  .refine(
    (pin) =>
      pin.source !== "google-fonts" || commit.safeParse(pin.version).success,
  );
export type FontSource = z.infer<typeof fontSourceSchema>;

const decision = z.enum(["allow", "deny", "unknown"]);
export const fontRightsSchema = z.strictObject({
  server: decision,
  thirdPartyRender: decision,
  privateUse: decision,
  sharedUse: decision,
  distributeOriginal: decision,
  redistributeInPack: decision,
  unpack: decision,
  convert: decision,
  modify: decision,
  embedPdf: decision,
  subsetPdf: decision,
  deliverSvg: decision,
  backup: decision,
  restore: decision,
});
export type FontRights = z.infer<typeof fontRightsSchema>;
export const fontLicenseEvidenceSchema = z.strictObject({
  licenseName: label.refine(
    (name) => new TextEncoder().encode(name).length <= 256,
  ),
  licenseText: fontBlobSchema.extend({ size: size.max(65536) }),
  copyright: label,
  reservedNames: z.array(label).max(32),
  documents: z
    .array(
      z.strictObject({
        role: z.enum(["notice", "exception", "terms", "copyright", "other"]),
        name: label,
        blob: fontBlobSchema,
      }),
    )
    .max(16),
  basis: z.enum(["declaration", "review"]),
  evidence: fontBlobSchema,
  rights: fontRightsSchema,
});
export type FontLicenseEvidence = z.infer<typeof fontLicenseEvidenceSchema>;

const faceIndex = z.int().min(0).max(31);
function contiguousFaces(list: readonly { index: number }[]) {
  return list.every((face, i) => face.index === i);
}
const catalogueFace = z.strictObject({
  index: faceIndex,
  family: label,
  style: label,
  postScriptName: label,
  weight: z.int().min(1).max(1000),
});
const filename = z.string().max(maxFontFilenameBytes);
const sourceFile = z.strictObject({
  filename: filename.refine(
    (name) =>
      isFontFilename(name) ||
      /^[A-Za-z0-9][A-Za-z0-9_.-]*\.(otc|woff2?)$/i.test(name),
  ),
  version,
  original: fontBlobSchema,
  faces: z.array(catalogueFace).min(1).max(32).refine(contiguousFaces),
  source: fontSourceSchema,
});

// Local observations. Neither catalogue claims nor registration imply a load.
export const fontCatalogueEntrySchema = sourceFile.extend({
  license: fontLicenseEvidenceSchema.nullable(),
  engines: z.array(engine).max(2),
});
export type FontCatalogueEntry = z.infer<typeof fontCatalogueEntrySchema>;

// Server-side review only. Paths never appear in a catalogue result.
export const reviewedFontRecordSchema = z.strictObject({
  entry: fontCatalogueEntrySchema,
  output: fontBlobSchema,
  chargedBytes: z.int().positive(),
  path: z.string().min(1).max(512),
  releaseAssetPath: z.string().min(1).max(256).nullable(),
  member: z.string().min(1).max(512).nullable(),
});
export type ReviewedFontRecord = z.infer<typeof reviewedFontRecordSchema>;

export function allowsFontAcquisition({
  entry,
  member,
}: Pick<ReviewedFontRecord, "entry" | "member">) {
  const rights = entry.license?.rights;
  return (
    rights?.server === "allow" &&
    rights.backup === "allow" &&
    rights.restore === "allow" &&
    ((member === null && !/\.woff2?$/i.test(entry.filename)) ||
      rights.unpack === "allow")
  );
}

// inspectFont reads at most 1024 UTF-16BE bytes per name and signed 16.16 axes.
const fontName = boundedLabel(512);
const coordinate = z
  .number()
  .min(-32768)
  .lt(32768)
  .refine((value) => Number.isInteger(value * 65536));
const axis = z
  .strictObject({
    tag: z.string().regex(/^[ -~]{4}$/),
    min: coordinate,
    default: coordinate,
    max: coordinate,
  })
  .refine((a) => a.min <= a.default && a.default <= a.max);
const colorTags = ["COLR", "CBDT", "sbix", "SVG "] as const;
const detail = fontDetailSchema.shape.faces.element.shape;
const inspectionFace = catalogueFace
  .extend({
    family: fontName,
    legacyFamily: fontName.exactOptional(),
    style: fontName,
    postScriptName: fontName,
    version: fontName,
    width: z.int().min(1).max(9),
    slant: detail.slant.unwrap(),
    variable: z.boolean(),
    axes: z
      .array(axis)
      .min(1)
      .max(64)
      .refine((axes) => new Set(axes.map((a) => a.tag)).size === axes.length)
      .exactOptional(),
    colorTables: z
      .array(z.enum(colorTags))
      .max(colorTags.length)
      .refine((tags) => {
        const ordered = colorTags.filter((tag) => tags.includes(tag));
        return (
          ordered.length === tags.length &&
          tags.every((tag, i) => tag === ordered[i])
        );
      }),
    math: z.boolean(),
    verticalMetrics: z.boolean(),
    fsType: z.literal(0),
    outlines: detail.outlines,
  })
  .refine((face) => face.variable === (face.axes !== undefined));

export const fontInspectionSchema = z
  .strictObject({
    original: fontBlobSchema,
    output: fontBlobSchema,
    filename: filename.refine(isFontFilename),
    faces: z.array(inspectionFace).min(1).max(32).refine(contiguousFaces),
    unpack: z
      .strictObject({
        format: z.enum(["woff", "woff2"]),
        tool,
        options: fontBlobSchema,
      })
      .nullable(),
  })
  .refine(
    ({ filename, faces }) =>
      /\.ttc$/i.test(filename) ||
      (faces.length === 1 &&
        faces[0]?.outlines === (/\.otf$/i.test(filename) ? "cff" : "truetype")),
  )
  .refine(
    ({ original, output, unpack }) =>
      unpack !== null ||
      (original.sha256 === output.sha256 && original.size === output.size),
  );
export type FontInspection = z.infer<typeof fontInspectionSchema>;

// In-process approval for one offline official pack attempt.
export interface FontPackOperation {
  operationId: string;
  ownerId: string;
  targetId: number;
  revision: number;
  manifestSha256: string;
  filesSha256: string;
  runtimeDigest: string;
  engine: "lualatex" | "xelatex";
  recipeSha256: string;
  workerId: string;
  expiresAt: number;
  challenge: string;
}

// Internal registration record. The immutable declaration and face list stay
// in font_versions. No upload or transfer format accepts this object.
export const fontRegistrationEvidenceSchema = z
  .strictObject({
    fontId: fontIdSchema,
    ownerUserId: z.string().min(1),
    version: label,
    origin: z.union([
      z.enum(["manual", "offline-pack"]),
      fontSourceSchema.shape.source,
    ]),
    source: fontSourceSchema.nullable(),
    original: fontBlobSchema,
    output: fontBlobSchema,
    unpack: fontInspectionSchema.shape.unpack,
    license: fontLicenseEvidenceSchema,
  })
  .refine(({ origin, source, license }) =>
    source === null
      ? origin === "manual" || origin === "offline-pack"
      : origin === source.source && license.basis === "review",
  );
export type FontRegistrationEvidence = z.infer<
  typeof fontRegistrationEvidenceSchema
>;

const registration = {
  id: fontIdSchema,
  output: fontBlobSchema,
  faceIndex,
  scope: fontSummarySchema.shape.scope,
};
export const fontAvailabilitySchema = z.discriminatedUnion("stage", [
  z.strictObject({
    stage: z.literal("catalogue"),
    entry: fontCatalogueEntrySchema,
  }),
  z.strictObject({
    stage: z.literal("inspected"),
    inspection: fontInspectionSchema,
  }),
  z.strictObject({
    stage: z.literal("registered"),
    ...registration,
    state: fontSummarySchema.shape.state,
  }),
  z.strictObject({
    stage: z.literal("usable"),
    ...registration,
    state: z.literal("ready"),
    runtimeDigest,
    engine,
  }),
]);
export type FontAvailability = z.infer<typeof fontAvailabilitySchema>;
export const fontGuidanceSchema = z.discriminatedUnion("action", [
  z
    .strictObject({
      action: z.literal("acquire"),
      entry: fontCatalogueEntrySchema,
      faceIndex,
    })
    .refine((choice) => choice.faceIndex < choice.entry.faces.length),
  z.strictObject({
    action: z.literal("select"),
    candidate: z.int().min(0).max(63),
  }),
  z.strictObject({
    action: z.literal("tex_environment"),
    packageId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/),
  }),
  z.strictObject({ action: z.enum(["choose", "not_checked"]) }),
]);
export type FontGuidance = z.infer<typeof fontGuidanceSchema>;

const packIdentity = z.strictObject({
  id,
  version: z
    .string()
    .regex(/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/),
});
export const officialFontPackRefSchema = packIdentity.extend({
  manifestSha256: sha256,
});
export type OfficialFontPackRef = z.infer<typeof officialFontPackRefSchema>;

const packFile = sourceFile
  .extend({ license: fontLicenseEvidenceSchema })
  .refine(
    ({ license }) =>
      license.basis === "review" &&
      license.rights.redistributeInPack === "allow",
  );

// Field order is part of the signed format, including nested strict objects.
export const officialFontPackManifestSchema = z
  .strictObject({
    format: z.literal("official-font-pack-v1"),
    pack: packIdentity,
    runtimeDigests: z.array(runtimeDigest).min(1).max(16),
    dependencies: z.array(officialFontPackRefSchema).max(16),
    sourceCommit: commit,
    tools: z.array(tool).min(1).max(32),
    inventory: fontBlobSchema,
    files: z.array(packFile).min(1).max(16),
  })
  .refine(
    ({ pack, dependencies, files }) =>
      !dependencies.some((dep) => dep.id === pack.id) &&
      new Set(dependencies.map((dep) => dep.id)).size === dependencies.length &&
      new Set(files.map((f) => f.filename.toLowerCase())).size === files.length,
  )
  .refine(({ inventory, files }) => {
    const sizes = new Map([[inventory.sha256, inventory.size]]);
    for (const { source, original, license } of files) {
      for (const blob of [
        source.artifact,
        original,
        license.licenseText,
        license.evidence,
        ...license.documents.map((doc) => doc.blob),
      ]) {
        if (sizes.has(blob.sha256) && sizes.get(blob.sha256) !== blob.size)
          return false;
        sizes.set(blob.sha256, blob.size);
      }
    }
    return true;
  });
export type OfficialFontPackManifest = z.infer<
  typeof officialFontPackManifestSchema
>;
export const maxOfficialFontManifestBytes = 1024 ** 2;
export function officialFontPackManifestBytes(
  manifest: OfficialFontPackManifest,
) {
  const bytes = new TextEncoder().encode(
    JSON.stringify(officialFontPackManifestSchema.parse(manifest)),
  );
  if (bytes.length > maxOfficialFontManifestBytes)
    throw new RangeError("Oversized font manifest");
  return bytes;
}

// Stored alongside the manifest. A receipt identifies bytes, never trust.
export const fontPackAttestationSchema = z.strictObject({
  subject: officialFontPackRefSchema,
  bundle: fontBlobSchema,
});
export type FontPackAttestation = z.infer<typeof fontPackAttestationSchema>;

// Ephemeral, local dispatch only. The digest covers the entire LF-framed
// transfer including private declarations, which stay with the store.
export const fontDispatchSchema = z.strictObject({
  attempt: z.uuidv4(),
  expires: z.int().positive(),
  transfer: sha256,
  files: z
    .array(
      fontBlobSchema.extend({
        filename: filename.refine(isFontFilename),
      }),
    )
    .min(1)
    .max(16),
});
export type FontDispatch = z.infer<typeof fontDispatchSchema>;

// Only prospective load metadata crosses the SQLite boundary. The issuer
// keeps the preparation ID, operation, connection and credentials in memory.
const principal = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);
const loadMember = z.strictObject({ id: fontIdSchema, output: fontBlobSchema });
export const preparationDispatchSchema = z.strictObject({
  id: z.uuidv4(),
  apiId: principal,
  epoch: z.uuidv4(),
  preparationHash: sha256,
  generation: sha256,
  deadline: z.int().positive(),
  batch: z.strictObject({
    format: z.literal("font-preparation-dispatch-v1"),
    securityVersion: z.int().positive(),
    actor: z.strictObject({
      type: z.enum(["user", "service_account"]),
      id: principal,
      userId: principal,
    }),
    selected: z.array(loadMember).max(15),
    added: z
      .array(
        loadMember.extend({
          faceIndices: z
            .array(faceIndex)
            .min(1)
            .max(32)
            .refine((list) => list.every((index, i) => index === i)),
        }),
      )
      .min(1)
      .max(16),
    engine,
    runtimeDigest,
    registrationDigest: sha256,
    planDigest: sha256,
    expiresAt: z.int().positive(),
  }),
});
export type PreparationDispatch = z.infer<typeof preparationDispatchSchema>;

// Keep the ordinary upload, pack and load protocol closed to web fonts.
const webFilename = filename.regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*\.woff2?$/i);
export const fontSupplyDispatchSchema = fontDispatchSchema.extend({
  kind: z.literal("font-supply-v1"),
  files: z.tuple([fontBlobSchema.extend({ filename: webFilename })]),
});

// Fixed labels for opaque outer bytes. Only the independent review selects
// the reader mode and the member.
export const fontArchiveDispatchSchema = fontDispatchSchema.extend({
  kind: z.literal("font-archive-v1"),
  files: z.tuple([
    fontBlobSchema.extend({
      filename: z.enum(["artifact.zip", "artifact.deb"]),
    }),
  ]),
});

// Private input from the operation owner on each side, never a wire field.
export const fontSupplyReviewSchema = z.strictObject({
  claimId: fontDispatchSchema.shape.attempt,
  operationId: z.string().min(1).max(128),
  userId: z.string().min(1).max(128),
  reviewSha256: sha256,
  observedAt: z.int().nonnegative(),
  expiresAt: z.int().positive(),
  supply: reviewedFontRecordSchema.pick({
    entry: true,
    member: true,
    output: true,
  }),
});
export type FontSupplyReview = z.infer<typeof fontSupplyReviewSchema>;

export {
  releaseMetadataSchema,
  fontsourceMetadataSchema,
  fontsourceGrantSchema,
  fontsourceResponseSchema,
} from "./font-source-metadata.js";
export const offlineFontReviewSchema = z.strictObject({
  observedAt: z.int().nonnegative(),
  expiresAt: z.int().positive(),
  record: reviewedFontRecordSchema,
  metadata: z.unknown(),
});

export const maxOfflineFontReviewBytes = 256 * 1024;

// Private release data. Only a complete, nonempty ledger can grant a review.
export const fontReviewLedgerSchema = z.strictObject({
  schemaVersion: z.literal(1),
  applicationVersion: version,
  complete: z.literal(true),
  issuedAt: z.int().positive(),
  expiresAt: z.int().positive(),
  entries: z
    .array(
      z.strictObject({
        pin: fontSourceSchema,
        sha256,
        repository: releaseMetadataSchema.shape.repository,
        repositoryId: releaseMetadataSchema.shape.repositoryId,
        review: z.string().min(1).max(maxOfflineFontReviewBytes),
        evidence: z.array(z.string().min(1)).min(2).max(18),
        inspection: fontInspectionSchema,
        frameSha256: sha256,
      }),
    )
    .min(1)
    .max(4096),
});

// Shared framing for historical storage and live verification. Decoding
// establishes neither an active approval nor a source-specific identity.
export function decodeOfflineFontReview(bytes: Uint8Array) {
  if (bytes.byteLength > maxOfflineFontReviewBytes)
    throw new Error("Oversized font review");
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  const input: unknown = JSON.parse(text);
  if (JSON.stringify(input) !== text) throw new Error("Invalid font review");
  return offlineFontReviewSchema.parse(input);
}

// Storage index only. Releases are in dependency order, with the root last.
// The pins identify historical bytes and cannot authenticate a new operation.
export const fontPackEvidenceSchema = z.strictObject({
  runtimeDigest,
  filesSha256: sha256,
  releases: z
    .array(
      z.strictObject({
        pin: fontPackAttestationSchema.extend({ sourceCommit: commit }),
        manifestSize: size.max(maxOfficialFontManifestBytes),
        inventory: fontBlobSchema,
        dependencies: officialFontPackManifestSchema.shape.dependencies,
      }),
    )
    .min(1)
    .max(17),
  // Per release: manifest, proof, inventory and up to 16 sets of
  // original, licence, review and 16 accompanying files.
  blobs: z
    .array(fontBlobSchema)
    .min(1)
    .max(17 * (3 + 16 * 19)),
});
export type FontPackEvidence = z.infer<typeof fontPackEvidenceSchema>;

// Internal projection of the Admin API's existing application state read.
// Require positive evidence of idle operation and completed slot selection.
export const fontUpdateIdleStateSchema = z.object({
  version: z.literal(1),
  activeOperationId: z.null(),
  persistenceError: z.null(),
  lastError: z.null(),
  lastOperationId: z
    .string()
    .regex(/^updop_[A-Za-z0-9_-]+$/)
    .nullable(),
  lastOperationOutcome: z
    .enum(["succeeded", "failed", "interrupted"])
    .nullable(),
  updater: z.object({
    status: z.literal("ready"),
    running: z.object({
      slotId: sha256,
      commit,
      version: version.regex(/^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/),
    }),
    selectedSlotId: sha256,
    candidateSlotId: z.null(),
    pending: z.literal(false),
    bootstrap: z.literal(false),
  }),
  refreshEvents: z
    .array(
      z.object({
        id: z.string().regex(/^[a-f0-9]{32}$/),
        at: z.iso.datetime({ precision: 3 }),
        result: z.enum(["success", "failure"]),
      }),
    )
    .min(1)
    .max(60),
});

export function idleFontUpdateState(state: unknown) {
  const parsed = fontUpdateIdleStateSchema.safeParse(state);
  if (!parsed.success) return;
  const { updater, lastOperationId, lastOperationOutcome, refreshEvents } =
    parsed.data;
  if (
    updater.running.slotId === updater.selectedSlotId &&
    (lastOperationId === null) === (lastOperationOutcome === null) &&
    new Set(refreshEvents.map(({ id }) => id)).size === refreshEvents.length
  )
    return parsed.data;
}

// Keep names, raw pins and operation IDs out of both administration clients.
export const fontUpdateViewLimit = 10;
const fontOperationView = z
  .strictObject({
    type: z.enum(["apply", "automatic-apply"]),
    status: z.enum(["running", "failed", "succeeded"]),
    role: z.enum(["active", "last_good", "retained", "staged"]).nullable(),
    startedAt: z.iso.datetime({ precision: 3 }),
    finishedAt: z.iso.datetime({ precision: 3 }).nullable(),
    failure: z
      .enum(["interrupted", "preparation", "validation", "cancelled"])
      .nullable(),
    cancellationReason: z.literal("storage_changed").optional(),
    retired: z.literal(true).optional(),
  })
  .refine(
    (op) =>
      op.retired === undefined ||
      (op.status === "succeeded" &&
        op.role === "retained" &&
        op.finishedAt !== null &&
        op.failure === null &&
        op.cancellationReason === undefined),
  )
  .refine(
    (op) =>
      op.cancellationReason === undefined ||
      (op.status === "failed" &&
        op.failure === "cancelled" &&
        op.role === null &&
        op.finishedAt !== null),
  );
export const fontDeferralLabels = {
  legacy_writers_unknown: "fontLegacyWriters",
  writers_unknown: "fontWriters",
  upload_protection_unknown: "fontUploadProtection",
  exclusion_unavailable: "fontExclusion",
  run_record_unknown: "fontRunRecord",
  lease_unknown: "fontLease",
  backup_running: "fontBackupRunning",
  unknown: "fontUnknownReason",
} as const;
const fontRetirementView = z.strictObject({
  collection: z.literal("disabled"),
  lastDeferral: z
    .strictObject({
      reason: z.enum(
        Object.keys(fontDeferralLabels) as (keyof typeof fontDeferralLabels)[],
      ),
      checkedAt: z.iso.datetime({ precision: 3 }),
    })
    .nullable(),
});

const bytes = z.int().nonnegative();
export const fontUpdateViewSchema = z.strictObject({
  sources: z.literal("unconfigured"),
  fontsourcePaused: z.boolean(),
  effective: z.strictObject({
    acquisition: z.literal("disabled"),
    normalUpdates: z.literal("disabled"),
    securityUpdates: z.literal("disabled"),
    automaticRepair: z.literal("disabled"),
    activation: z.literal("disabled"),
  }),
  readiness: z.literal("unknown"),
  updateAvailability: z.literal("unknown"),
  capacity: z.strictObject({
    usedBytes: bytes,
    limitBytes: bytes,
    remainingBytes: bytes,
  }),
  truncated: z.boolean(),
  targets: z
    .array(
      z.strictObject({
        id: z.int().positive(),
        provider: fontSourceSchema.shape.source.or(z.literal("official-pack")),
        revision: z.int().nonnegative(),
        configured: z.strictObject({
          enabled: z.boolean(),
          normalUpdates: z.boolean(),
          securityUpdates: z.boolean(),
          pinned: z.boolean(),
        }),
        activeRevision: z.int().positive().nullable(),
        lastGoodRevision: z.int().positive().nullable(),
        retirement: fontRetirementView.optional(),
        history: z.array(fontOperationView).max(fontUpdateViewLimit),
        historyTruncated: z.boolean(),
      }),
    )
    .max(fontUpdateViewLimit),
});
export type FontUpdateView = z.infer<typeof fontUpdateViewSchema>;

const targetView = fontUpdateViewSchema.shape.targets.element;
export const fontPreferencesSchema = targetView.shape.configured
  .omit({ pinned: true })
  .extend({
    id: targetView.shape.id,
    expectedRevision: targetView.shape.revision.max(
      Number.MAX_SAFE_INTEGER - 1,
    ),
    reason: adminMutationReasonSchema,
  });
export type FontPreferences = z.infer<typeof fontPreferencesSchema>;
export const savedFontPreferencesSchema = targetView
  .pick({ id: true, configured: true })
  .extend({
    revision: z.int().positive(),
    ...fontUpdateViewSchema.pick({
      sources: true,
      fontsourcePaused: true,
      effective: true,
    }).shape,
  });

export function confirmedFontPreferences(
  value: unknown,
  expected: FontPreferences,
) {
  const { data } = savedFontPreferencesSchema.safeParse(value);
  if (
    data &&
    data.id === expected.id &&
    data.revision === expected.expectedRevision + 1 &&
    data.configured.enabled === expected.enabled &&
    data.configured.normalUpdates === expected.normalUpdates &&
    data.configured.securityUpdates === expected.securityUpdates
  )
    return data;
  return undefined;
}
