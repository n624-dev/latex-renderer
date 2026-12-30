import { z } from "zod";

// Offline projections retain every match for the reviewed selection.
const slug = z
  .string()
  .max(96)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const version = z
  .string()
  .max(64)
  .regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
const weight = z.int().min(1).max(1000);
const variant = z.strictObject({
  subset: slug,
  language: z
    .string()
    .max(64)
    .regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/),
  style: z.enum(["normal", "italic"]),
  weight,
  weightRange: z.tuple([weight, weight]).nullable(),
  variable: z.boolean(),
});
const githubId = z.int().positive();
const evidenceHash = z.string().regex(/^[a-f0-9]{64}$/);
export const releaseMetadataSchema = z.strictObject({
  responseSha256: evidenceHash,
  repository: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/),
  repositoryId: githubId,
  releaseId: githubId,
  tag: z
    .string()
    .max(64)
    .regex(/^v?\d+(?:\.\d+)*$/),
  commit: z.string().regex(/^[a-f0-9]{40}$/),
  immutable: z.literal(true),
  draft: z.literal(false),
  prerelease: z.literal(false),
  assets: z
    .array(
      z.strictObject({
        id: githubId,
        name: z
          .string()
          .max(200)
          .regex(/^[A-Za-z0-9][A-Za-z0-9_.+-]*$/),
        state: z.literal("uploaded"),
        digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
        size: z.int().positive(),
        redirectPath: z
          .string()
          .max(256)
          .regex(
            /^github-production-release-asset\/[1-9]\d*\/[a-f0-9]+(?:-[a-f0-9]+)*$/,
          ),
      }),
    )
    .length(1),
});

export const fontsourceMetadataSchema = z.strictObject({
  selection: variant,
  api: z.strictObject({
    responseSha256: evidenceHash,
    responseSize: z
      .int()
      .positive()
      .max(256 * 1024),
    origin: z.literal("https://api.fontsource.org"),
    id: slug,
    family: z.string().min(1).max(256),
    version,
    variants: z.array(variant.extend({ path: z.string().max(256) })).length(1),
  }),
  distribution: z.strictObject({
    packageSha256: evidenceHash,
    package: z.string().max(128),
    version,
    files: z
      .array(
        variant.extend({
          path: z.string().max(256),
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
          size: z.int().positive(),
        }),
      )
      .length(1),
  }),
});

// Restricted detail-response profile. Never use provider links as destinations.
export const fontsourceResponseSchema = z.strictObject({
  id: slug,
  family: z.string().min(1).max(256),
  version: z.string().min(1).max(128),
  npmVersion: version,
  subsets: z.array(slug).min(1).max(64),
  styles: z.array(variant.shape.style).min(1).max(2),
  weights: z.array(weight).min(1).max(100),
  variable: z.boolean(),
  variants: z.record(
    z.string().regex(/^(?:[1-9][0-9]{0,2}|1000)$/),
    z.record(
      z.string().regex(/^(normal|italic)$/),
      z.record(
        slug,
        z.strictObject({
          url: z.strictObject({
            woff: z.string().max(512).optional(),
            woff2: z.string().max(512).optional(),
          }),
        }),
      ),
    ),
  ),
});

const grant = z.strictObject({
  operationId: z.string().min(1).max(128),
  reviewSha256: evidenceHash,
  rendering: z.literal(false),
  fromDocument: z.literal(false),
});
export const fontsourceGrantSchema = z.discriminatedUnion("trigger", [
  grant.extend({
    trigger: z.literal("admin-selection"),
    adminId: z.string().min(1).max(128),
    securityVersion: z.int().positive(),
  }),
  grant.extend({
    trigger: z.literal("enabled-update"),
    ownerId: z.string().min(1).max(128),
  }),
  grant.extend({ trigger: z.literal("pack-build") }),
]);
