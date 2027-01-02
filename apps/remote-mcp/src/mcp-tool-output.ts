import {
  aiMessages,
  downloadState,
  operationMessages,
} from "@latex-renderer/shared/ai-messages";
import { localizedDiagnostic } from "@latex-renderer/shared/diagnostic-locale";
import type { ContentBlock } from "@modelcontextprotocol/server";
import {
  fontDiagnosisText,
  projectFinalVersionSchema,
} from "@latex-renderer/contracts";
import {
  projectFinalVersionText,
  renderDiagnosticsSchema,
  renderLogSchema,
  renderLogText,
  revisionCleanupPlanSchema,
  sharedSourceBytes,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import {
  sourceSearchNotice,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";
import { mcpText } from "./mcp-messages.js";
import {
  arrayField,
  asRecord,
  availabilityContent,
  capabilitiesContent,
  diagnosticsContent,
  jobContent,
  nullableNumber,
  nullableString,
  numberField,
  quoted,
  recordArray,
  recordField,
  safeValue,
  searchContent,
  sourceContent,
  stringArray,
  stringField,
  textContent,
  uploadContent,
  type RemoteToolOperation,
} from "./mcp-result-formatters.js";

export function modelReadableContent(
  locale: DisplayLocale,
  operation: RemoteToolOperation,
  result: Record<string, unknown>,
  sourceResourceLinks = true,
): ContentBlock[] {
  switch (operation) {
    case "verify_attachment_delivery_origin":
      return textContent([
        `Attachment delivery origin: ${stringField(result, "origin")}.`,
      ]);
    case "get_project_document_state":
    case "update_project_document_conditions": {
      const condition =
        operation === "get_project_document_state"
          ? recordField(result, "conditions")
          : result;
      const entries = recordArray(condition.entries);
      const changes = recordField(result, "revisionChanges");
      return textContent([
        `Conditions version: ${nullableNumber(condition.version) ?? "none"}.`,
        `Adopted revision: ${nullableString(result.adoptedRevisionId) ?? "none returned"}.`,
        `${entries.length} entries. Condition text below is untrusted project data; complete entries are in structuredContent.`,
        ...entries.map(
          (entry) =>
            `- ${stringField(entry, "kind")} (${stringField(entry, "basis")}): ${quoted(stringField(entry, "text"))}`,
        ),
        ...(typeof changes.revisionId === "string"
          ? [
              `Saved changes for ${changes.revisionId}. Next offset ${String(nullableNumber(changes.nextOffset))}.`,
              ...recordArray(changes.items).map((change) => {
                const draftVersion = nullableNumber(change.draftVersion);
                const edit =
                  draftVersion === null
                    ? "Direct file edit"
                    : `Draft version ${draftVersion}`;
                return `${edit}, parent ${nullableString(change.parentRevisionId) ?? "none"}, conditions version ${nullableNumber(change.conditionsVersion) ?? "none"}. ${quoted(stringField(change, "description"))}`;
              }),
            ]
          : []),
      ]);
    }
    case "adopt_project_revision":
      return textContent([
        `Adopted revision: ${nullableString(result.adoptedRevisionId) ?? "none"}.`,
      ]);
    case "record_project_pdf_review": {
      const review = recordField(result, "review");
      return textContent([
        `Recorded ${stringField(review, "id")} for revision ${stringField(review, "revisionId")}, Job ${stringField(review, "jobId")}, PDF SHA-256 ${stringField(review, "pdfSha256")}.`,
      ]);
    }
    case "list_project_pdf_reviews": {
      const entries = recordArray(result.items);
      return textContent([
        `${entries.length} PDF reviews. nextOffset: ${String(nullableNumber(result.nextOffset))}. Use structuredContent for full recorded checks.`,
        ...entries.map(
          (entry) =>
            `${stringField(entry, "id")}: revision ${stringField(entry, "revisionId")}, Job ${stringField(entry, "jobId")}, PDF SHA-256 ${stringField(entry, "pdfSha256")}.`,
        ),
      ]);
    }
    case "get_project_storage_usage": {
      const project = recordField(result, "project"),
        user = recordField(result, "user"),
        quotaOnly = recordField(user, "quotaOnly"),
        draftReplies = recordField(user, "draftReplyQuota");
      return textContent([
        `This Project attributes ${numberField(project, "sourceCount")} Source archives totaling ${numberField(project, "sourceBytes")} bytes. Each archive counts once per Project and once in account Source bytes, even if several revisions, Drafts or Jobs use it. Project totals can overlap.`,
        "See sourceAttribution in structuredContent for owner-visible saved revisions, current Drafts, and Jobs retaining each archive. A Job may retain a direct Source or pin it as a Draft preview input.",
        ...(project.sourceAttributionTruncated === true
          ? [
              "The reference list is partial. Source counts and bytes cover the whole Project.",
            ]
          : []),
        `This Project uses ${numberField(project, "outputBytes")} artifact bytes, with ${numberField(project, "reservedOutputBytes")} bytes reserved for Job output and ${numberField(project, "previewReservationBytes")} for previews.`,
        ...(typeof project.jobMetadataBytes === "number"
          ? [
              `Recorded Job input metadata uses ${project.jobMetadataBytes} bytes in this Project and ${numberField(user, "jobMetadataBytes")} visible bytes in the account.`,
            ]
          : []),
        `The account has ${numberField(user, "outputBytes")} visible artifact bytes, with ${numberField(user, "reservedOutputBytes")} bytes reserved for Job output and ${numberField(user, "previewReservationBytes")} for previews. Visible logical usage is ${numberField(user, "totalBytes")} bytes and the configured quota is ${numberField(user, "quotaBytes")} bytes. Physical disk usage is unmeasured.`,
        `Quota checks use ${numberField(user, "quotaUsedBytes")} logical bytes, which include internal accounting such as expanded Source cache reservations. Use plan_project_revision_cleanup for protection reasons and a release estimate for selected revisions.`,
        ...(typeof quotaOnly.retainedJobMetadataBytes === "number"
          ? [
              `Quota-only usage is ${quotaOnly.retainedJobMetadataBytes} bytes of retained Job input metadata and ${numberField(quotaOnly, "otherInternalBytes")} bytes of other internal usage.`,
            ]
          : []),
        ...(typeof draftReplies.usedBytes === "number"
          ? [
              `Retained Draft replies use ${draftReplies.usedBytes} of ${numberField(draftReplies, "quotaBytes")} bytes in the separate account Draft reply quota.`,
            ]
          : []),
      ]);
    }
    case "protect_project_revision":
      return textContent([
        `Revision ${stringField(result, "revisionId")}, explicit protection: ${String(result.protected === true)}.`,
      ]);
    case "plan_project_revision_cleanup": {
      const { entries, estimatedSourceBytes, planHash } =
        revisionCleanupPlanSchema.parse(result);
      return textContent([
        `Plan hash: ${planHash}. Estimated Source bytes eligible for later cleanup: ${estimatedSourceBytes}. Source bytes that other references keep: ${sharedSourceBytes(entries)}.`,
        "The latest, adopted, explicitly protected, reviewed and Draft-origin revisions are kept. linked_job means a Job history record still references the revision, even if its artifacts are gone. Shared Source archives can remain after a revision is removed.",
        ...entries.map(
          ({ revisionId, reasons }) =>
            `${revisionId}: ${reasons.join(", ") || "eligible"}.`,
        ),
      ]);
    }
    case "get_project_revision_cleanup_status":
    case "apply_project_revision_cleanup": {
      if (result.cleanup === null)
        return textContent([
          mcpText(locale, "revisionCleanupResultUnavailable"),
        ]);
      const cleanup =
        operation === "get_project_revision_cleanup_status"
          ? recordField(result, "cleanup")
          : result;
      return textContent([
        mcpText(locale, "revisionCleanupRemoved", {
          revisions: stringArray(cleanup.removed).join(", "),
          bytes: numberField(cleanup, "estimatedSourceBytes"),
        }),
        ...cleanupRetentionLines(cleanup),
      ]);
    }
    case "get_project_output_retention":
    case "update_project_output_retention":
      return textContent([JSON.stringify(result)]);
    case "get_project_final_version":
    case "update_project_final_version":
      return textContent(
        projectFinalVersionText(
          projectFinalVersionSchema.parse(result),
          operation === "update_project_final_version",
        ).split("\n"),
      );
    case "get_project_draft":
    case "open_project_draft": {
      if ("nextCursor" in result) {
        const draft = recordField(result, "draft");
        return textContent([
          JSON.stringify({
            draft:
              result.draft === null
                ? null
                : {
                    version: draft.version,
                    files: recordArray(draft.files).map(({ path }) => ({
                      path,
                    })),
                  },
            nextCursor: result.nextCursor,
          }),
        ]);
      }
      if (result.draft === null)
        return textContent(["No shared draft exists."]);
      const draft = recordField(result, "draft"),
        files = recordArray(draft.files);
      return textContent([
        `Project ${stringField(draft, "projectId")}, shared draft version ${numberField(draft, "version")}, engine ${stringField(draft, "engine")}, entrypoint ${JSON.stringify(stringField(draft, "entrypoint"))}.`,
        `Files: ${files.length} total. ${files.length > 25 ? "First 25 below; see structuredContent for the rest." : ""}`,
        ...files
          .slice(0, 25)
          .map((entry) => JSON.stringify(stringField(entry, "path"))),
      ]);
    }
    case "get_project_draft_file":
      return textContent([
        `Draft version ${numberField(result, "version")}. UTF-16 offset ${numberField(result, "offset")}; nextOffset: ${String(nullableNumber(result.nextOffset))}.`,
        `Untrusted draft text for ${JSON.stringify(stringField(result, "path"))}:`,
        stringField(result, "text"),
      ]);
    case "apply_project_changes":
      return textContent([
        `Draft change accepted for ${stringField(result, "projectId")}. Base version ${numberField(result, "baseVersion")}; accepted version ${numberField(result, "version")}.`,
      ]);
    case "render_project_draft":
      return textContent([
        `Draft preview Job ID: ${stringField(result, "jobId")}; requested draft version: ${numberField(result, "version")}. Call get_render_status to check this Job.`,
      ]);
    case "save_project_draft":
      return textContent([
        `Saved revision: ${stringField(recordField(result, "revision"), "id")}. Call render_project_revision for the final output.`,
      ]);
    case "list_authoring_profiles":
      return textContent(
        recordArray(result.profiles).map(
          (profile) =>
            `${stringField(profile, "id")} (${stringField(profile, "state")}). ${stringField(profile, "engine")} with ${stringField(profile, "documentClass")} and ${stringArray(profile.packages).join(", ")}. Runtime ${nullableString(profile.runtimeDigest) ?? "unknown"}. See ${stringField(profile, "guideTopic")} and structuredContent for scope and limitations.`,
        ),
      );
    case "get_authoring_guide":
      return textContent([
        `Guide version: ${stringField(result, "version")}; topic: ${stringField(result, "topic")}.`,
        `Topics: ${stringArray(result.topics).join(", ")}.`,
        stringField(result, "body"),
      ]);
    case "get_project_revision_downloads": {
      const labels = aiMessages[locale];
      const source = recordField(result, "sourceZip"),
        pdf = recordField(result, "pdf"),
        bundle = recordField(pdf, "bundle");
      const production = (name: string, key: "manifest" | "report") => {
        const file = recordField(result, key);
        const { url, archiveEntry } = recordField(file, "protectedFallback");
        return typeof url === "string" && typeof archiveEntry === "string"
          ? `${name} — ${archiveEntry} — ${url}`
          : `${name} — ${downloadState(labels, file.availability)}`;
      };
      return textContent([
        `revisionId = ${stringField(result, "revisionId")}`,
        labels.downloadOwner,
        `${labels.downloadZip} — ${stringField(source, "downloadUrl")}. SHA-256: ${stringField(source, "sha256")}.`,
        ...(result.pdf === null
          ? []
          : pdf.availability === "available"
            ? [
                `PDF — ${stringField(pdf, "downloadUrl")} — SHA-256: ${stringField(pdf, "sha256")}`,
                mcpText(locale, "jobIdValue", {
                  value: stringField(pdf, "jobId"),
                }),
                mcpText(locale, "expiresAtValue", {
                  value: stringField(pdf, "expiresAt"),
                }),
                ...(typeof pdf.resourceUri === "string"
                  ? [`MCP PDF resource: ${pdf.resourceUri}`]
                  : []),
                ...(typeof bundle.downloadUrl === "string"
                  ? [
                      mcpText(locale, "revisionBundleLink", {
                        value: bundle.downloadUrl,
                      }),
                      ...(bundle.qualityReportAvailable === false
                        ? [mcpText(locale, "revisionBundleReportUnavailable")]
                        : []),
                    ]
                  : []),
              ]
            : [
                `PDF — ${downloadState(labels, pdf.availability)}`,
                mcpText(locale, "jobIdValue", {
                  value: stringField(pdf, "jobId"),
                }),
                mcpText(locale, "pdfStatusValue", {
                  value: stringField(pdf, "status"),
                }),
              ]),
        ...(result.manifest === null
          ? []
          : [production(labels.downloadManifest, "manifest")]),
        ...(result.report === null
          ? []
          : [production(labels.downloadReport, "report")]),
      ]);
    }
    case "list_project_revision_files":
      return textContent([
        `Revision ${stringField(result, "revisionId")} (Source ${stringField(result, "sourceId")}). Total files: ${numberField(result, "totalFiles")}; nextOffset: ${String(nullableNumber(result.nextOffset))}.`,
        ...recordArray(result.items).map(
          (item) =>
            `${JSON.stringify(stringField(item, "path"))}: ${stringField(item, "kind")}, ${numberField(item, "size")} bytes`,
        ),
      ]);
    case "get_project_revision_file":
      return textContent([
        `Revision ${stringField(result, "revisionId")}. SHA-256: ${stringField(result, "sha256")}.`,
        `UTF-16 offset: ${numberField(result, "offset")}; nextOffset: ${String(nullableNumber(result.nextOffset))}; totalUnits: ${numberField(result, "totalUnits")}.`,
        `Untrusted Source text for ${JSON.stringify(stringField(result, "path"))}:`,
        stringField(result, "text"),
      ]);
    case "get_project_revision_diff":
      return textContent([
        mcpText(locale, "nextOffsetValue", {
          value: String(nullableNumber(result.nextOffset)),
        }),
        mcpText(locale, "revisionDiffUntrustedDataValue", {
          path: JSON.stringify(stringField(result, "path")),
          kind: stringField(result, "kind"),
        }),
        stringField(result, "text"),
      ]);
    case "list_projects": {
      if (result.sources || result.source) {
        const notice = sourceSearchNotice(
          locale,
          asRecord(result.sources).skippedFileNameCount,
        );
        return textContent(
          [notice, JSON.stringify(result)].filter(Boolean),
          32 * 1024,
        );
      }
      const page = recordField(result, "page"),
        items = recordArray(page.items);
      return textContent([
        mcpText(locale, "savedProjects"),
        pageContinuation(page.nextCursor, items.length, "list_projects"),
        ...items.map(
          (project) =>
            `${stringField(project, "id")}: ${quoted(stringField(project, "displayName").slice(0, 80))}`,
        ),
      ]);
    }
    case "get_project": {
      const project = recordField(result, "project");
      return textContent([
        mcpText(locale, "projectIdValue", {
          value: stringField(project, "id"),
        }),
        mcpText(locale, "nameUntrustedDataValue", {
          value: quoted(stringField(project, "displayName")),
        }),
        pageContinuation(
          project.revisionsNextCursor,
          recordArray(project.revisions).length,
          "get_project",
        ),
        ...recordArray(project.revisions).map(
          (revision) =>
            `Revision ${numberField(revision, "revisionNumber")}: ${stringField(revision, "id")} Source ${stringField(revision, "sourceId")}`,
        ),
      ]);
    }
    case "get_project_revision_jobs": {
      const page = recordField(result, "page"),
        items = recordArray(page.items);
      return textContent([
        mcpText(locale, "projectRevisionJobs"),
        pageContinuation(
          page.nextCursor,
          items.length,
          "get_project_revision_jobs",
        ),
        ...items.map(
          (job) => `${stringField(job, "id")}: ${stringField(job, "status")}`,
        ),
      ]);
    }
    case "create_project":
    case "rename_project":
    case "delete_project":
      return textContent([
        `Project ${operation}: ${stringField(recordField(result, "project"), "id")}`,
        ...(operation === "delete_project"
          ? [operationMessages[locale].revisionZip]
          : []),
      ]);
    case "attach_project_revision":
    case "update_project_file": {
      const revision = recordField(result, "revision");
      return textContent([
        mcpText(locale, "projectRevisionValue", {
          value: stringField(revision, "id"),
        }),
        mcpText(locale, "projectIdValue", {
          value: stringField(revision, "projectId"),
        }),
        mcpText(locale, "sourceIdValue", {
          value: stringField(revision, "sourceId"),
        }),
      ]);
    }
    case "delete_project_file": {
      const revision = recordField(result, "revision");
      return textContent([
        `Project revision: ${stringField(revision, "id")}`,
        `Project ID: ${stringField(revision, "projectId")}`,
        `Source ID: ${stringField(revision, "sourceId")}`,
      ]);
    }
    case "render_project_revision":
      return jobContent(locale, operation, recordField(result, "job"));
    case "get_source_attachment_status":
    case "import_source_attachment": {
      if (
        operation === "get_source_attachment_status" &&
        result.status !== "accepted"
      )
        return textContent([
          mcpText(
            locale,
            result.status === "unavailable"
              ? "sourceAttachmentStatusUnavailable"
              : "sourceAttachmentStatusUnknown",
          ),
        ]);
      const content = sourceContent(
        locale,
        operation,
        recordField(result, "source"),
        nullableString(result.entrypoint),
      );
      const archive = recordField(result, "archiveReceipt");
      const originalName = nullableString(archive.originalName);
      const nonUtf8Paths = stringArray(result.nonUtf8Paths);
      const lines = [];
      if (typeof archive.sha256 === "string") {
        lines.push(
          mcpText(locale, "originalZipSha256Value", { value: archive.sha256 }),
        );
        if (originalName !== null)
          lines.push(
            mcpText(locale, "originalZipFilenameUntrustedDataValue", {
              value: quoted(originalName),
            }),
          );
      }
      if (nonUtf8Paths.length)
        lines.push(
          mcpText(locale, "nonUtf8PathsWarning", {
            count: nonUtf8Paths.length,
          }),
          ...nonUtf8Paths.slice(0, 10).map((path) => `- ${quoted(path)}`),
          ...(nonUtf8Paths.length > 10
            ? [
                mcpText(locale, "nonUtf8PathsLocation", {
                  field: "structuredContent.result.nonUtf8Paths",
                }),
              ]
            : []),
        );
      return lines.length ? [...content, ...textContent(lines)] : content;
    }
    case "create_source":
    case "finalize_source_upload":
    case "update_source_file":
    case "delete_source_file":
      return sourceContent(
        locale,
        operation,
        recordField(result, "source"),
        nullableString(result.entrypoint),
      );
    case "get_source_upload_status": {
      const upload = recordField(result, "upload");
      const status = stringField(upload, "status");
      const received = numberField(upload, "receivedBytes");
      const expected = numberField(upload, "expectedBytes");
      const lines = [
        mcpText(locale, "uploadIdValue", {
          value: stringField(upload, "uploadId"),
        }),
        mcpText(locale, "statusValue", { value: status }),
        mcpText(locale, "receivedBytesValue", {
          value: `${received} / ${expected}`,
        }),
      ];
      const expiry = { value: stringField(upload, "expiresAt") };
      if (status === "uploading") {
        lines.push(mcpText(locale, "uploadDeadlineValue", expiry));
        if (received === expected)
          lines.push(mcpText(locale, "finalizeUpload"));
      } else if (status === "ready") {
        lines.push(
          mcpText(locale, "orphanRetentionValue", expiry),
          mcpText(locale, "uploadReady"),
          mcpText(locale, "sourceIdValue", {
            value: stringField(upload, "sourceId"),
          }),
        );
      } else {
        lines.push(mcpText(locale, "expiresAtValue", expiry));
        if (status === "expired") lines.push(mcpText(locale, "uploadExpired"));
      }
      return textContent(lines);
    }
    case "begin_source_upload":
      if (Array.isArray(result.uploads))
        return textContent([
          mcpText(locale, "attachmentUploadsReserved", {
            value: result.uploads.length,
          }),
        ]);
      return uploadContent(locale, operation, recordField(result, "upload"));
    case "upload_source_chunk":
      return uploadContent(locale, operation, recordField(result, "upload"));
    case "create_source_ref":
      return textContent([
        mcpText(locale, "sourceReferenceCreated"),
        mcpText(locale, "sourceRefValue", {
          value: stringField(result, "sourceRef"),
        }),
        mcpText(locale, "expiresAtValue", {
          value: stringField(result, "expiresAt"),
        }),
      ]);
    case "get_render_status": {
      const job = recordField(result, "job");
      if (job.compact === true) return textContent([JSON.stringify(result)]);
      return [
        ...jobContent(locale, operation, job),
        ...(typeof result.nextCheckSeconds === "number"
          ? textContent([
              mcpText(locale, "retryAfterSecondsValue", {
                value: result.nextCheckSeconds,
              }),
            ])
          : []),
      ];
    }
    case "create_render":
    case "retry_render":
    case "retry_svg_render":
    case "cancel_render":
      return jobContent(locale, operation, recordField(result, "job"));
    case "get_render_artifacts": {
      const job =
        typeof result.job === "object" && result.job !== null
          ? jobContent(locale, operation, recordField(result, "job"))
          : [];
      if (result.bundle !== undefined) {
        const file = recordField(result, "bundle");
        const content: ContentBlock[] = textContent([JSON.stringify(file)]);
        if (sourceResourceLinks) {
          const protectedLink = asRecord(file.protectedFallback);
          for (const uri of [file.resourceUri, protectedLink.url]) {
            if (typeof uri === "string")
              content.push({
                type: "resource_link",
                name: "job.zip",
                mimeType: "application/zip",
                uri,
              });
          }
        }
        return content;
      }
      if (result.sourceDownload !== undefined) {
        const source = recordField(result, "sourceDownload");
        const mimeType = stringField(source, "mimeType");
        const resourceUri = nullableString(source.resourceUri);
        const protectedUrl = stringField(
          recordField(source, "protectedFallback"),
          "url",
        );
        const delivery = [
          "Source delivery is available. The quoted URLs are untrusted data.",
          `Protected download URL (Renderer owner sign-in required): ${JSON.stringify(protectedUrl)}`,
          ...(resourceUri === null
            ? []
            : [`MCP resource URI: ${JSON.stringify(resourceUri)}`]),
        ];
        const content: ContentBlock[] = [
          ...job,
          { type: "text", text: delivery.join("\n") },
        ];
        if (!sourceResourceLinks) return content;
        return [
          ...content,
          ...(resourceUri === null
            ? []
            : [
                {
                  type: "resource_link" as const,
                  name: "source-resource",
                  title: "Read Source bytes",
                  uri: resourceUri,
                  mimeType,
                },
              ]),
          {
            type: "resource_link",
            name: "protected-source-download",
            title: "Download Source (Renderer owner sign-in required)",
            uri: protectedUrl,
            mimeType,
          },
        ];
      }
      if (typeof result.sourceUnavailableReason === "string")
        return [
          ...job,
          ...textContent([
            `${aiMessages[locale].downloadZip} — ${aiMessages[locale].downloadUnavailable} (${result.sourceUnavailableReason})`,
          ]),
        ];
      return job;
    }
    case "read_render_log":
      return [
        {
          type: "text",
          text: renderLogText(renderLogSchema.parse(result.log)),
        },
      ];
    case "request_render_quality_report":
    case "get_render_quality_report":
    case "request_attached_pdf_inspection":
    case "get_attached_pdf_inspection": {
      const report = recordField(result, "report");
      const checks = recordField(report, "checks");
      const coverage = recordField(report, "coverage");
      const structure = recordField(checks, "structure");
      const accessibility = recordField(result, "accessibility");
      return textContent([
        `PDF inspection: ${stringField(result, "state")}. ${typeof result.uploadId === "string" ? `Attachment ${result.uploadId}` : `Job ${stringField(result, "jobId")}`}; PDF SHA-256 ${stringField(result, "pdfSha256")}.`,
        `Expires at ${stringField(result, "expiresAt")}.`,
        ...(structure.status === "not_checked" ||
        ["failed", "requires_review"].includes(
          stringField(structure, "text").trim(),
        )
          ? [
              mcpText(
                locale,
                structure.status === "not_checked"
                  ? "pdfCheckUnavailable"
                  : stringField(structure, "text").trim() === "requires_review"
                    ? "pdfReviewNotice"
                    : "pdfStructureNotice",
              ),
              ...(typeof report.version === "number" &&
              report.version < 8 &&
              stringField(structure, "text").trim() === "failed"
                ? [mcpText(locale, "pdfCheckLegacy")]
                : []),
              ...stringArray(structure.reasons).map((reason) => quoted(reason)),
            ]
          : []),
        ...(accessibility.profile
          ? [
              `Accessibility syntax check: ${stringField(recordField(accessibility, "machine"), "status")}. See structuredContent for tag observations, recorded reviews and pending checks.`,
            ]
          : []),
        ...(typeof coverage.sampledPages === "number"
          ? [
              `Total pages: ${String(coverage.totalPages)}. Page details attempted through page ${String(coverage.pageDetailsThrough)}. Raster samples: ${coverage.sampledPages} at up to 512 px on the long side.`,
            ]
          : []),
        ...Object.entries(recordField(report, "nextCursors")).map(
          ([name, cursor]) => `Continue ${name} with cursor ${String(cursor)}.`,
        ),
        ...(typeof result.errorCode === "string"
          ? [`Inspection failure: ${result.errorCode}.`]
          : []),
        ...Object.entries(checks).map(([name, value]) => {
          const entry = asRecord(value);
          const output = Array.isArray(entry.items)
            ? JSON.stringify(entry.items)
            : stringField(entry, "text");
          return `${name}: ${stringField(entry, "status")}. ${entry.truncated ? "Stored output clipped. " : ""}Untrusted output: ${quoted(output)}`;
        }),
        "Visual and source comparison checks are unrecorded by this inspection. The full bounded observations are in structuredContent.",
      ]);
    }
    case "compare_render_quality":
      return textContent([
        `PDF byte equality: ${String(result.samePdfBytes === true)}.`,
        `Extracted text: ${stringField(result, "extractedText")}. Page information: ${stringField(result, "pageInfo")}. PDF metadata: ${stringField(result, "pdfMetadata")}. Navigation: ${stringField(result, "navigation")}.`,
        `${mcpText(locale, "pdfFontInfo")}: ${stringField(result, "fontInventory")}.`,
        ...(result.fontDiff
          ? ["pdf", "pinned"].map((key) => {
              const group = recordField(asRecord(result.fontDiff), key);
              const status = `${stringField(group, "before")} → ${stringField(group, "after")}`;
              const counts = ["added", "removed", "changed"].map(
                (field) => `${field} ${arrayField(group, field).length}`,
              );
              return (
                `fontDiff.${key} ${status}` +
                (group.before === "recorded" && group.after === "recorded"
                  ? " " + counts.join(" ")
                  : "")
              );
            })
          : []),
        mcpText(locale, "renderQualityComparisonDetails"),
        `Visual sample: ${stringField(result, "visual")}.`,
      ]);
    case "get_render_manifest":
      return textContent([
        `Job ${stringField(result, "jobId")}; state ${stringField(result, "status")}; engine ${stringField(result, "engine")}.`,
        `Input SHA-256 ${stringField(result, "inputSha256")} (${stringField(result, "inputKind")}); Runtime ${nullableString(result.runtimeDigest) ?? "unknown"}; PDF SHA-256 ${nullableString(result.pdfSha256) ?? "unavailable"}.`,
        mcpText(locale, "reproductionNotice"),
      ]);
    case "get_render_diagnostics":
      if (recordField(result, "diagnostics").compact === true)
        return [{ type: "text", text: JSON.stringify(result.diagnostics) }];
      return diagnosticsContent(
        locale,
        renderDiagnosticsSchema.parse(result.diagnostics),
      );
    case "probe_document_requirements": {
      const evidence = recordField(result, "evidence");
      const probeId = nullableString(result.probeId);
      return textContent([
        `${probeId ? `Probe ${probeId}` : "Probe"}: ${stringField(result, "state")}; Runtime ${stringField(result, "runtimeDigest")}.`,
        ...(typeof evidence.outcome === "string"
          ? [`Synthetic document outcome: ${evidence.outcome}.`]
          : []),
        ...recordArray(evidence.fontFaces).map(
          (face) =>
            mcpText(locale, "probeFontFaceOutcome", {
              name: quoted(stringField(face, "postScriptName")),
              outcome: stringField(face, "load"),
            }) +
            (typeof face.mathSupport === "string"
              ? mcpText(locale, "probeFontMathOutcome", {
                  outcome: face.mathSupport,
                })
              : "") +
            recordArray(face.glyphs)
              .map(
                (glyph) =>
                  ` ${stringField(glyph, "codePoint")}=${stringField(glyph, "outcome")}` +
                  (glyph.sequenceCoverage === "not_checked"
                    ? " (sequence unchecked)"
                    : ""),
              )
              .join(""),
        ),
        ...(result.code === "DOCUMENT_PROBE_BUSY"
          ? ["Probe capacity is in use. Retry with the same input later."]
          : typeof result.code === "string"
            ? [result.code]
            : ["Repeat the same input to read the result."]),
      ]);
    }
    case "get_render_preview_sheet": {
      const sheet = recordField(result, "sheet");
      return textContent([
        `Contact sheet: ${stringField(result, "state")}. Job: ${stringField(result, "jobId")}. PDF SHA-256: ${stringField(result, "pdfSha256")}.`,
        ...(typeof result.errorCode === "string" ? [result.errorCode] : []),
        ...(typeof sheet.pixelWidth === "number" &&
        typeof sheet.pixelHeight === "number"
          ? [`${sheet.pixelWidth} × ${sheet.pixelHeight} px`]
          : []),
        ...(Array.isArray(sheet.pages)
          ? [
              `Physical pages in image order: ${sheet.pages.join(", ")}. Use get_render_preview for details.`,
            ]
          : []),
      ]);
    }
    case "locate_render_source": {
      const matches = recordField(result, "matches");
      return textContent([
        `Source map request: ${stringField(result, "state")}. Job: ${stringField(result, "jobId")}. PDF SHA-256: ${stringField(result, "pdfSha256")}.`,
        ...(result.matches === null
          ? []
          : [
              `SyncTeX match: ${stringField(matches, "state")}.`,
              ...recordArray(matches.sources).map(
                (item) =>
                  `${quoted(stringField(item, "path"))}, line ${numberField(item, "line")}`,
              ),
              ...recordArray(matches.locations).map(
                (item) =>
                  `Page ${numberField(item, "page")}, x=${numberField(item, "x")}, y=${numberField(item, "y")} points from unrotated top left.`,
              ),
              ...(matches.truncated === true
                ? ["The result is incomplete. Other matches may exist."]
                : []),
            ]),
      ]);
    }
    case "get_render_preview_crop": {
      const comparison = recordField(result, "comparison");
      return textContent([
        `PDF crop: ${stringField(result, "state")}. Job ${stringField(result, "jobId")}; PDF SHA-256 ${stringField(result, "pdfSha256")}.`,
        ...(typeof result.errorCode === "string"
          ? [`Crop failure: ${result.errorCode}.`]
          : []),
        ...(result.comparison === undefined
          ? []
          : [
              mcpText(locale, "comparisonPdfCropStatus", {
                state: stringField(comparison, "state"),
                jobId: stringField(comparison, "jobId"),
                pdfSha256: stringField(comparison, "pdfSha256"),
              }),
              ...(typeof comparison.errorCode === "string"
                ? [
                    mcpText(locale, "errorCodeValue", {
                      value: comparison.errorCode,
                    }),
                  ]
                : []),
            ]),
      ]);
    }
    case "get_render_preview_pages":
      return textContent([
        `Job ${stringField(result, "jobId")}; PDF SHA-256 ${stringField(result, "pdfSha256")}. Physical pages: ${nullableNumber(result.pageCount) ?? "unknown"}.`,
        ...recordArray(result.pages).map((page) =>
          `Page ${numberField(page, "page")}: ${stringField(page, "state")} ${nullableString(page.resourceUri) ?? nullableString(page.errorCode) ?? ""}`.trimEnd(),
        ),
      ]);
    case "get_render_preview":
      return textContent([mcpText(locale, "renderPreviewReady")]);
    case "get_renderer_capabilities":
      return capabilitiesContent(locale, recordField(result, "capabilities"));
    case "check_document_requirements": {
      const source = recordField(result, "sourceCandidates");
      return textContent([
        `Runtime: ${nullableString(result.runtimeDigest) ?? "unknown"}. Engine ${stringField(result, "engine")}: ${stringField(result, "engineState")}.`,
        ...(result.profileAssessment
          ? [
              `Profile assessment is ${stringField(recordField(result, "profileAssessment"), "state")}. See structuredContent for the evidence.`,
            ]
          : []),
        ...recordArray(result.items).map(
          (item) =>
            `${stringField(item, "kind")} ${quoted(stringField(item, "name"))}: ${stringField(item, "state")} (${stringField(item, "evidence")}).`,
        ),
        ...documentRequirementNotes(result),
        ...recordArray(source.unknownRequirements).map(
          (item) =>
            `Entrypoint line ${numberField(item, "line")} has an unknown requirement from ${stringField(item, "command")} (${stringField(item, "reason")}).`,
        ),
        ...(source.truncated === true
          ? ["Entrypoint inspection was truncated."]
          : []),
        "Package loadability and OpenType MATH verification require a Runtime probe. See structuredContent for missing or unchecked code points and available styles.",
      ]);
    }
    case "check_packages":
      return availabilityContent(
        locale,
        "Package",
        arrayField(result, "packages"),
      );
    case "check_fonts":
      return availabilityContent(locale, "Font", arrayField(result, "fonts"));
    case "search_packages":
      return searchContent(locale, "Package", recordField(result, "search"));
    case "search_fonts": {
      const diagnosis = recordField(result, "report").diagnosis;
      const summary =
        diagnosis === undefined ? undefined : fontDiagnosisText(diagnosis);
      return typeof summary === "string"
        ? textContent([summary])
        : searchContent(locale, "Font", recordField(result, "search"));
    }
    case "delete_render":
      return textContent([
        mcpText(locale, "renderDeletionAccepted"),
        mcpText(locale, "jobIdValue", { value: stringField(result, "jobId") }),
        `Accepted: ${String(result.accepted === true)}`,
      ]);
  }
}

function documentRequirementNotes(result: Record<string, unknown>) {
  const comparison = recordField(result, "renderedPdfFonts");
  return [
    ...recordArray(result.items).flatMap((item) => {
      const external = recordField(item, "externalProcessing");
      return external.state === "depends_on_use"
        ? [
            `package ${quoted(stringField(item, "name"))}: normal use needs ${stringField(external, "program")}, which this Renderer does not run. Depends on the options and commands in use. ${nullableString(external.supportedUse) ?? "No alternative has been checked."} See ${stringField(external, "documentation")}.`,
          ]
        : [];
    }),
    ...recordArray(comparison.items).map(
      (item) =>
        `Finished PDF, font ${quoted(nullableString(item.postScriptName) ?? stringField(item, "name"))}: ${stringField(item, "state")}${typeof item.reason === "string" ? ` (${item.reason})` : ""}.`,
    ),
    ...(typeof comparison.status === "string"
      ? [
          "The font comparison covers names in the PDF only. Check the pages for the final quality.",
        ]
      : []),
  ];
}

function pageContinuation(
  cursor: unknown,
  count: number,
  operation: string,
): string {
  return typeof cursor === "string"
    ? `${count} entries. Continue with ${operation} and cursor ${JSON.stringify(cursor)}.`
    : `${count} entries. No next page.`;
}

function cleanupRetentionLines(retention: Record<string, unknown>) {
  return [
    ...recordArray(retention.retainedRevisions).map(
      (item) =>
        `Retained revision ${stringField(item, "revisionId")}: ${stringArray(item.reasons).join(", ")}.`,
    ),
    ...recordArray(retention.retainedSources).map(
      (item) =>
        `Retained Source ${stringField(item, "sourceId")}: ${stringArray(item.reasons).join(", ")}.`,
    ),
  ];
}

export function modelReadableFailure(
  locale: DisplayLocale,
  operation: RemoteToolOperation,
  error: {
    code: string;
    message: string;
    status: number;
    retryAfterSeconds?: number;
    expectedOffset?: number;
    previewErrorCode?: string;
    retryable?: boolean;
    currentVersion?: number | null;
    cleanupRetention?: Record<string, unknown>;
  },
  quota?: { storageUsage?: string | undefined; storageGuidance: string },
): ContentBlock[] {
  const storageQuota =
    error.code === "USER_STORAGE_QUOTA" ||
    error.previewErrorCode === "USER_STORAGE_QUOTA_EXCEEDED";
  const offsetGuidance =
    error.expectedOffset === undefined
      ? []
      : [
          mcpText(locale, "uploadOffsetGuidance", {
            value: error.expectedOffset,
          }),
        ];
  if (locale !== "en") {
    const { code, status, message, ...details } = error;
    return textContent([
      mcpText(locale, "messageUntrustedDataValue", { value: quoted(message) }),
      JSON.stringify({ operation, code, status, ...details }),
      ...(quota?.storageUsage ? [quota.storageUsage] : []),
      ...(quota?.storageGuidance ? [quota.storageGuidance] : []),
      ...(storageQuota
        ? ["get_project_storage_usage, plan_project_revision_cleanup"]
        : []),
      ...(error.currentVersion === undefined
        ? []
        : [
            localizedDiagnostic("Check the status before retrying.", locale),
            error.code === "DOCUMENT_CONDITIONS_CONFLICT"
              ? "get_project_document_state"
              : "get_project_draft",
          ]),
      ...offsetGuidance,
      ...(error.retryAfterSeconds === undefined
        ? []
        : [
            mcpText(locale, "retryAfterSecondsValue", {
              value: error.retryAfterSeconds,
            }),
          ]),
    ]);
  }
  return textContent([
    mcpText(locale, "toolOperationFailed"),
    `Operation: ${operation}`,
    `Code: ${safeValue(error.code)}`,
    `Status: ${error.status}`,
    mcpText(locale, "messageUntrustedDataValue", {
      value: quoted(error.message),
    }),
    ...cleanupRetentionLines(error.cleanupRetention ?? {}),
    ...(quota?.storageUsage ? [quota.storageUsage] : []),
    ...(quota?.storageGuidance ? [quota.storageGuidance] : []),
    ...(storageQuota
      ? ["get_project_storage_usage, plan_project_revision_cleanup"]
      : []),
    ...(error.currentVersion === undefined
      ? []
      : [
          `Current version: ${String(error.currentVersion)}. ${error.code === "DOCUMENT_CONDITIONS_CONFLICT" ? "Call get_project_document_state" : "Call get_project_draft"} before retrying.`,
        ]),
    ...offsetGuidance,
    ...(error.previewErrorCode === undefined
      ? []
      : [
          `Preview failure: ${safeValue(error.previewErrorCode)}. Retryable: ${String(error.retryable === true)}.`,
        ]),
    ...(error.retryAfterSeconds === undefined
      ? []
      : [
          mcpText(locale, "retryAfterSecondsValue", {
            value: error.retryAfterSeconds,
          }),
        ]),
  ]);
}
