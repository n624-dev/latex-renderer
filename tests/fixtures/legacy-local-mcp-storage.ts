// Zod output schema excerpts from v1.7.4 (9cffd2e5).
import { z } from "../../packages/contracts/node_modules/zod/index.js";
import {
  projectIdSchema,
  projectRevisionIdSchema,
  renderEngineSchema,
  renderOutputsSchema,
} from "../../packages/contracts/src/index.js";

const projectId = projectIdSchema;
const revisionId = projectRevisionIdSchema;
const jobId = z.string().regex(/^job_[a-f0-9]{32}$/);
const sourceId = z.string().regex(/^source_[a-f0-9]{32}$/);
const bytes = z.number().int().nonnegative();

const rendererMcpRecoveryDetailsSchema = z.object({
  retryAfterSeconds: z.number().int().positive().optional(),
  expectedOffset: z.number().int().nonnegative().optional(),
  previewErrorCode: z
    .string()
    .regex(/^[A-Z0-9_]{1,64}$/)
    .optional(),
  retryable: z.boolean().optional(),
  currentVersion: z.number().int().nonnegative().nullable().optional(),
});
const errorSchema = z
  .object({
    code: z.string(),
    message: z.string(),
    status: z.number().int(),
    ...rendererMcpRecoveryDetailsSchema.shape,
  })
  .strict();

// Tool text carries the localized diagnostic. Describe the structured byte
// counts as a map so the catalogue stays within the wire size limit.
const quotaToolDetailsSchema = z.object({
  storageQuota: z.object({
    requestedBytes: z.int().nonnegative(),
    used: z.int().nonnegative(),
    maximum: z.int().nonnegative(),
    visible: z.record(z.string(), z.int().nonnegative()),
  }),
});
const quotaErrorSchema = errorSchema.extend({
  details: quotaToolDetailsSchema.optional(),
});
const draftVersion = z.number().int().positive();
const draftPath = z.string().min(1).max(2048);
const draftFileSha256 = z.string().regex(/^[a-f0-9]{64}$/);
const draftFileResult = z
  .object({ path: draftPath, sha256: draftFileSha256 })
  .strict();
const draftChangeResultSchema = z
  .object({
    projectId: projectIdSchema,
    baseVersion: draftVersion,
    version: draftVersion,
    changedPaths: z.array(draftPath),
    summary: z
      .object({
        files: z.array(
          z.discriminatedUnion("kind", [
            draftFileResult.extend({ kind: z.enum(["added", "modified"]) }),
            z.object({ kind: z.literal("deleted"), path: draftPath }).strict(),
            draftFileResult.extend({
              kind: z.literal("renamed"),
              fromPath: draftPath,
            }),
          ]),
        ),
        buildSettings: z
          .object({
            entrypoint: z
              .object({ before: draftPath, after: draftPath })
              .strict()
              .optional(),
            engine: z
              .object({ before: renderEngineSchema, after: renderEngineSchema })
              .strict()
              .optional(),
            outputs: z
              .object({
                before: renderOutputsSchema.unwrap(),
                after: renderOutputsSchema.unwrap(),
              })
              .strict()
              .optional(),
          })
          .strict(),
        noOp: z
          .boolean()
          .describe(
            "True when file contents, paths, and build settings are unchanged. The accepted draft version still advances.",
          ),
      })
      .strict()
      .optional()
      .describe(
        "Summary with resulting file SHA-256 digests. Absent on replay of edits accepted before summaries.",
      ),
  })
  .strict();
const storageResult = z
  .object({
    projectId,
    measuredAt: z.string(),
    project: z
      .object({
        sourceCount: bytes,
        sourceBytes: bytes,
        outputBytes: bytes,
        reservedOutputBytes: bytes,
        previewReservationBytes: bytes.optional(),
        sourceAttribution: z
          .array(
            z
              .object({
                sourceId,
                archiveBytes: bytes,
                revisions: z.array(
                  z.object({ projectId, revisionId }).strict(),
                ),
                draftProjectIds: z.array(projectId),
                jobs: z
                  .array(
                    z.strictObject({
                      jobId,
                      kind: z.enum(["source", "draft_input"]),
                    }),
                  )
                  .optional()
                  .describe(
                    "Owner-visible Jobs retaining this archive directly or as a pinned Draft preview input.",
                  ),
              })
              .strict(),
          )
          .optional()
          .describe(
            "Owner-visible revisions, Drafts by Project ID, and Jobs retaining these archives.",
          ),
        sourceAttributionTruncated: z
          .boolean()
          .optional()
          .describe(
            "Source totals cover the full Project even if some references are omitted.",
          ),
      })
      .strict(),
    user: z
      .object({
        sourceBytes: bytes,
        jobAndReservationBytes: bytes,
        outputBytes: bytes.optional(),
        reservedOutputBytes: bytes.optional(),
        legacyJobSourceBytes: bytes.optional(),
        previewReservationBytes: bytes,
        sourceTreeBytes: z.null(),
        draftCacheBytes: bytes,
        totalBytes: bytes.describe("Visible logical usage in the account breakdown."),
        quotaUsedBytes: bytes.optional().describe(
          "Quota usage includes internal reservations such as the expanded Source cache.",
        ),
        quotaBytes: bytes,
      })
      .strict(),
    physicalBytes: z.null(),
  })
  .strict();

export const legacyLocalMcpStorageParsers: Record<
  "get_project_storage_usage" | "apply_project_changes",
  z.ZodType
> = {
  get_project_storage_usage: z.strictObject({
    success: z.boolean(),
    operation: z.literal("get_project_storage_usage"),
    result: storageResult.optional(),
    error: errorSchema.optional(),
  }),
  apply_project_changes: z.strictObject({
    success: z.boolean(),
    operation: z.literal("apply_project_changes"),
    result: draftChangeResultSchema.optional(),
    error: quotaErrorSchema.optional(),
  }),
};
