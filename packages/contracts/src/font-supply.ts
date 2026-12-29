import { z } from "zod";
import {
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
