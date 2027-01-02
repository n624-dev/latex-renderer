import { readPdfSheet, sheetArguments, sheetProgram } from "./pdf-sheet.js";
import { readSyncResult, syncArguments, syncProgram } from "./pdf-sync.js";
import {
  DOCUMENT_CHECKER_VERSION,
  documentProbeCharacters,
  documentProbeFontMarker,
  documentProbeFontReportPrefix,
  documentProbeSchema,
  pdfInspectionInputSchema,
  pdfObservationNames,
  pdfCheckUnavailable,
  pdfStructureReasonBytes,
  pdfStructureReasonLines,
  type DocumentProbe,
} from "@latex-renderer/contracts";
import { pdfCropProgram, readPdfCrop } from "./pdf-crop.js";
import { readPdfNavigation } from "./pdf-navigation.js";
import { rmSync } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  statfs,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  lockdownGeneration,
  ARTIFACT_DOWNLOAD_LEASE_MS,
  PDF_INSPECTOR_VERSION,
  artifactStoragePath,
  pdfInspectionUploadDirectory,
  pdfInspectionUploadResult,
  protectArtifactDownloadLeases,
  type PdfInspectionRow,
  type ArtifactRow,
  type DocumentProbeRow,
  type RendererDatabase,
} from "@latex-renderer/database";
import { AppError, newId, nowIso, sha256Hex } from "@latex-renderer/shared";
import {
  syncFile,
  syncPublishedAncestors,
  syncRemovedAncestors,
} from "../../../deploy/scripts/durable-storage.mjs";
import { readArtifactSinglePass } from "./artifact-validator.js";
import type { WorkerConfig } from "./config.js";
import {
  dockerStopVerified,
  rendererContainerName,
  RendererCleanupDeferred,
  RendererOutputUnavailable,
} from "./docker.js";
import { runRendererStage } from "./renderer-stage.js";
import { readBoundedText } from "./metadata.js";
import { classifyRenderResult } from "./render-result.js";

const structureCaptureBytes = 8192;
const observationCaptureBytes = 128 * 1024;
const metadataCaptureBytes = 16 * 1024;
const pdfMetadataInspectorVersion = 6;
const structureReasonsInspectorVersion = 7;
const navigationCaptureBytes = 2 * 1024 ** 2;
// Matches the persisted pdf_inspections.result_json limit.
const savedInspectionBytes = 64 * 1024;

// The shell program is static. Neither document metadata nor MCP input is
// substituted into it. Existing Runtime images contain the required tools.
const inspect = String.raw`
umask 0007
export LC_ALL=C.UTF-8
pdf=/mnt/pdf/result.pdf
cd /work/output
printf "%s\n" fixed-long-edge-512-ppm-v1 > versions
# Drain excess output to preserve qpdf's exit code even for noisy files.
{
  # The shell and qpdf can have different AppArmor profiles. Verify both.
  if [ ! -r "$pdf" ]; then
    printf 'not_checked\n' > structure
    printf 'test -r [path] (exit 1)\n'
  elif ! timeout -k 1 2 head -c 1 "$pdf" 2>&1 >/dev/null; then
    printf 'not_checked\n' > structure
    printf 'head -c 1 [path]\n'
  elif timeout -k 2 8 qpdf --check "$pdf" 2>&1; then
    printf 'passed\n' > structure
  else
    result=$?
    case $result in
      2) printf 'failed\n' > structure ;;
      3) printf 'requires_review\n' > structure ;;
      *) printf 'not_checked %s\n' "$result" > structure ;;
    esac
  fi
} | { head -c ${structureCaptureBytes + 1} > qpdf-check; wc -c > /dev/null; }
timeout -k 1 2 qpdf --version >> versions 2>/dev/null || :
pdftoppm -v >> versions 2>&1
pdfinfo -v >> versions 2>&1
captureBytes=${observationCaptureBytes}
# Only discard the failed tool's output. A failed redirection may leave no file.
discard() {
  /usr/bin/perl -e '
    unless (unlink($ARGV[0]) || $!{ENOENT}) {
      warn "Cannot remove $ARGV[0]: $!\n";
      exit 1;
    }
  ' -- "$1"
}
observe() {
  name=$1
  shift
  cap=$captureBytes
  if [ "$paged" = "paged" ]; then
    (timeout -k 2 8 "$@" && touch "/tmp/$name.ok") |
      head -c "$((cap + 1))" > "$name"
    if [ ! -f "/tmp/$name.ok" ] && [ "$(wc -c < "$name")" -le "$cap" ]; then
      discard "$name"
    fi
  else
    timeout -k 2 8 "$@" > "$name" || discard "$name"
  fi
}
paged=$1
# Poppler clamps the requested last page to the document's length.
last=100
if [ "$paged" = "paged" ]; then last=2147483647; fi
observe page-info pdfinfo -f 1 -l "$last" -box "$pdf"
[ -f page-info ] || grep -Eq '^(failed|requires_review|not_checked( [0-9]+)?)$' structure
observe font-info pdffonts -f 1 -l "$last" "$pdf"
observe extracted-text pdftotext -f 1 -l "$last" -enc UTF-8 "$pdf" -
if ! grep -q '^not_checked' structure; then
  timeout -k 2 8 qpdf --json --json-key=outlines --json-key=pages "$pdf" > navigation || discard navigation
fi
# Fixed-size samples are comparable only with the same rasterizer version.
# Render at most 12 physical pages on explicit request. Never mark later
# pages or details finer than this sampling resolution as compared.
if timeout -k 2 12 pdftoppm -f 1 -l 12 -cropbox -scale-to 512 "$pdf" /tmp/final-page; then
  for raster in /tmp/final-page-*.ppm; do
    [ -f "$raster" ] || break
    sha256sum "$raster" | cut -d ' ' -f 1
  done > page-rasters
fi
if [ "$2" = "navigation" ] && ! grep -q '^not_checked' structure; then
  captureBytes=${navigationCaptureBytes} observe navigation-data qpdf --warning-exit-0 --json=2 --json-stream-data=none \
    --json-key=pages --json-key=outlines --json-key=qpdf "$pdf"
fi
if [ "$3" = "metadata" ]; then
  captureBytes=${metadataCaptureBytes}
  observe pdf-info-metadata pdfinfo -custom -isodates "$pdf"
  observe pdf-xmp-metadata pdfinfo -meta "$pdf"
fi
`;

const resultLimits = {
  versions: 512,
  structure: 100,
  "page-info": 12_000,
  "pdf-info-metadata": metadataCaptureBytes,
  "pdf-xmp-metadata": metadataCaptureBytes,
  "font-info": 8_000,
  "extracted-text": 8_000,
  navigation: 12_000,
  "page-rasters": 2048,
} as const;

export type ResultName = keyof typeof resultLimits | "qpdf-check";
function isPdfMetadata(name: string) {
  return name === "pdf-info-metadata" || name === "pdf-xmp-metadata";
}
const noObservation = {
  status: "not_checked",
  text: null,
  truncated: false,
} as const;
const pageableObservations: ReadonlySet<string> = new Set(pdfObservationNames);

function paths(config: WorkerConfig, id: string) {
  if (!/^(?:inspect|probe)_[a-f0-9]{32}$/.test(id))
    throw new Error("Invalid PDF inspection ID");
  const work = join(config.storageRoot, "pdf-inspections", id);
  return { work, input: join(work, "input"), output: join(work, "output") };
}

export async function outputText(
  directory: string,
  name: ResultName,
  paged: boolean,
) {
  const path = join(directory, name);
  const info = await lstat(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT")
      return undefined;
    throw error;
  });
  if (info === undefined) return [noObservation];
  if (!info.isFile() || info.nlink !== 1)
    throw new Error("Invalid PDF inspection output");
  const partBytes =
    name === "qpdf-check" ? structureCaptureBytes : resultLimits[name];
  const limit = paged ? observationCaptureBytes : partBytes;
  // Read one byte past the limit on every path. Without it, a multibyte
  // character that crosses the limit cannot be recognized as incomplete and
  // its leading bytes would be decoded as a replacement character.
  const size = Math.min(info.size, limit + 1);
  const file = await open(path, "r");
  try {
    const bytes = Buffer.alloc(size);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const utf8End = (end: number) => {
      for (
        let i = 0;
        i < 3 && end < bytesRead && ((bytes[end] ?? 0) & 0xc0) === 0x80;
        i++
      )
        end--;
      return end;
    };
    const captured = utf8End(Math.min(limit, bytesRead));
    const parts = [];
    let start = 0;
    do {
      const end = utf8End(Math.min(start + partBytes, captured));
      const truncated = info.size > end;
      const text = isPdfMetadata(name)
        ? truncated
          ? null
          : `sha256:${sha256Hex(bytes.subarray(start, end))}`
        : bytes
            .toString("utf8", start, end)
            // eslint-disable-next-line no-control-regex -- PDF and inspection output are untrusted.
            .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
      parts.push({
        status: "observed" as const,
        text,
        truncated,
      });
      start = end;
    } while (start < captured);
    return parts;
  } finally {
    await file.close();
  }
}

function pageItems<T>(items: Iterable<T>, incomplete: boolean) {
  let page: T[] = [];
  const pages = [page];
  let totalBytes = 0,
    pageBytes = 0;
  for (const item of items) {
    const bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes > 8_000 || totalBytes + bytes > 64_000) {
      incomplete = true;
      break;
    }
    if (pageBytes + bytes > 8_000) {
      page = [];
      pages.push(page);
      pageBytes = 0;
    }
    page.push(item);
    totalBytes += bytes;
    pageBytes += bytes;
  }
  return pages.map((items, i) => ({
    ...noObservation,
    status: "observed" as const,
    items,
    truncated: incomplete || i < pages.length - 1,
  }));
}

type ObservationPart = {
  status: "observed" | "not_checked";
  text: string | null;
  truncated: boolean;
  items?: unknown[];
  reasons?: string[];
};

function jsonBytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value));
}

/** Shortens the largest observations until the report fits its saved limit.
 * Every shortened observation ends with a part marked as truncated. */
export function fitSavedReport<
  T extends {
    tagStructure?: unknown;
    checks: Record<string, ObservationPart>;
    continuations: Record<string, ObservationPart[]> | undefined;
  },
>(report: T): T {
  const { checks } = report;
  // A structure with thousands of heading levels is reported as not checked.
  if (jsonBytes(report.tagStructure ?? null) > savedInspectionBytes / 4)
    report.tagStructure = undefined;
  let excess = jsonBytes(report) - savedInspectionBytes;
  const pages = Object.entries(report.continuations ?? {}).map(
    ([name, parts]) => ({
      name,
      parts,
      bytes: jsonBytes(parts),
    }),
  );
  while (excess > 0 && pages.length > 0) {
    const largest = pages.reduce((a, b) => (b.bytes > a.bytes ? b : a));
    // The part before a continuation is already marked as truncated.
    const removed = jsonBytes(largest.parts.pop()) + 1;
    largest.bytes -= removed;
    excess -= removed;
    if (largest.parts.length === 0) pages.splice(pages.indexOf(largest), 1);
  }
  report.continuations &&= Object.fromEntries(
    pages.map(({ name, parts }) => [name, parts]),
  );
  // JSON escaping can make even the first parts exceed the limit.
  while (jsonBytes(report) > savedInspectionBytes) {
    const [name, part] = Object.entries(checks).reduce((a, b) =>
      jsonBytes(b[1]) > jsonBytes(a[1]) ? b : a,
    );
    if (!part.text && !part.items?.length) break;
    checks[name] = {
      ...part,
      text:
        part.text
          ?.slice(0, part.text.length >> 1)
          // Do not keep half of a surrogate pair.
          .replace(/[\ud800-\udbff]$/, "") ?? null,
      ...(part.items && {
        items: part.items.slice(0, part.items.length >> 1),
      }),
      truncated: true,
    };
  }
  return report;
}

async function structureReasons(directory: string, exit?: string) {
  const [capture] = await outputText(directory, "qpdf-check", false);
  const reasons: string[] = [];
  let truncated = capture?.truncated ?? false;
  let remaining = pdfStructureReasonBytes;
  const message = capture?.text ?? "";
  const lines = message.split(/\r\n?|\n/);
  if (exit) lines.unshift(`qpdf --check (exit ${exit})`);
  for (const raw of lines) {
    const line = raw
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
      // Keep PDF keys such as /Root, but strip file paths before clipping.
      .replace(
        /\/(?:[^\s:(),/]+\/|(?:work|mnt|tmp|var|home|root|usr|etc)\b)[^\s:(),]*/g,
        "[path]",
      )
      .trim();
    if (
      !line ||
      /^(?:checking |PDF Version:|File is (?:not )?(?:encrypted|linearized)|No syntax or stream encoding errors|the file may still contain|qpdf: operation succeeded with warnings)/i.test(
        line,
      )
    )
      continue;
    if (reasons.length === pdfStructureReasonLines) {
      truncated = true;
      break;
    }
    if (reasons.length) remaining--;
    let reason = "";
    for (const character of line) {
      const size = Buffer.byteLength(character);
      if (size > remaining) {
        truncated = true;
        break;
      }
      remaining -= size;
      reason += character;
    }
    if (reason) reasons.push(reason);
    if (reason !== line) break;
  }
  // Exit 2 alone is inconclusive. Require evidence of a parser diagnostic
  // or a check that actually started before reporting a structural failure.
  const parsed =
    /^(?:checking |WARNING: |qpdf: (?:\/mnt\/pdf\/result\.pdf|\/work\/pdf\/result\.pdf)(?: |:))|\b(?:damaged|malformed|xref|trailer dictionary|syntax error|invalid PDF|not a PDF)\b/im.test(
      message,
    );
  return {
    reasons,
    truncated,
    unavailable: pdfCheckUnavailable(message),
    parsed,
  };
}

async function readQualityReport(
  directory: string,
  version: number,
  runtimeImage: string,
  paged: boolean,
  structuredNavigation: boolean,
) {
  const output: (readonly [string, ObservationPart[]])[] = await Promise.all(
    (Object.keys(resultLimits) as ResultName[])
      .filter(
        (name) =>
          version >= pdfMetadataInspectorVersion || !isPdfMetadata(name),
      )
      .map(async (name) => {
        const pageable = paged && pageableObservations.has(name);
        return [name, await outputText(directory, name, pageable)] as const;
      }),
  );
  let tagStructure: ReturnType<
    NonNullable<ReturnType<typeof readPdfNavigation>>["tagStructure"]
  >;
  if (structuredNavigation) {
    const raw = await readBoundedText(
      join(directory, "navigation-data"),
      navigationCaptureBytes + 1,
      "",
    );
    const truncated = Buffer.byteLength(raw) > navigationCaptureBytes;
    const navigation = truncated ? undefined : readPdfNavigation(raw);
    if (version >= 5) tagStructure = navigation?.tagStructure();
    const parts = (items: Iterable<object> | undefined) =>
      items
        ? pageItems(items, navigation?.incompleteOutlines ?? false)
        : [{ ...noObservation, truncated }];
    output.push(
      ["outlines", parts(navigation?.outlines)],
      ["internal-destinations", parts(navigation?.internalDestinations)],
    );
  }
  const checks: Record<string, ObservationPart> = Object.fromEntries(
    output.map(([name, parts]) => [name, parts[0] ?? noObservation]),
  );
  const structure = checks.structure;
  const status = structure?.text?.trim();
  const unchecked = /^not_checked(?: (\d{1,3}))?$/.exec(status ?? "");
  if (
    structure &&
    (unchecked || status === "failed" || status === "requires_review")
  ) {
    const details = await structureReasons(directory, unchecked?.[1]);
    const unavailable =
      unchecked ||
      details.unavailable ||
      (status === "failed" && (!details.parsed || !details.reasons.length));
    if (unavailable) {
      structure.status = "not_checked";
      structure.text = null;
    }
    if (version >= structureReasonsInspectorVersion) {
      structure.reasons = details.reasons;
      if (!structure.reasons.length && status === "failed")
        structure.reasons.push("qpdf --check (exit 2)");
      structure.truncated ||= details.truncated;
    }
  }
  const pageCount = checks["page-info"]?.text?.match(
    /^Pages:\s+([1-9]\d*)$/m,
  )?.[1];
  const totalPages = pageCount === undefined ? null : Number(pageCount);
  const report = {
    version,
    runtimeImage,
    tagStructure,
    checks,
    coverage: {
      totalPages,
      pageDetailsThrough:
        totalPages === null ? null : Math.min(totalPages, 100),
      sampledPages:
        checks["page-rasters"]?.text
          ?.split("\n")
          .filter((line) => /^[a-f0-9]{64}$/.test(line)).length ?? 0,
      maxSampleSidePixels: 512,
    },
    visual: "not_checked",
    sourceComparison: "not_checked",
    continuations: paged
      ? Object.fromEntries(
          output
            .filter(([, parts]) => parts.length > 1)
            .map(([name, parts]) => [name, parts.slice(1)]),
        )
      : undefined,
  };
  return fitSavedReport(report);
}

async function removeInspectionDirectory(work: string) {
  const info = await lstat(work).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT")
      return undefined;
    throw error;
  });
  if (info === undefined) return;
  if (!info.isDirectory() || (await realpath(work)) !== work)
    throw new Error("Invalid PDF inspection cleanup path");
  if (process.platform === "linux") {
    const mountPoints = (await readFile("/proc/self/mountinfo", "utf8"))
      .split("\n")
      .map((row) =>
        row
          .split(" ")[4]
          ?.replace(/\\([0-7]{3})/g, (_, digits: string) =>
            String.fromCharCode(parseInt(digits, 8)),
          ),
      );
    if (
      mountPoints.some((path) => path === work || path?.startsWith(work + "/"))
    )
      throw new Error("Unexpected PDF inspection mount");
  }
  await rm(work, { recursive: true, force: true });
}

function cleanup(config: WorkerConfig, id: string) {
  return removeInspectionDirectory(paths(config, id).work);
}

function attachedResultPath(storageRoot: string, uploadId: string, id: string) {
  return pdfInspectionUploadResult(
    pdfInspectionUploadDirectory(storageRoot, uploadId),
    id,
  );
}

export async function recoverPdfInspections(
  db: RendererDatabase,
  config: WorkerConfig,
) {
  const timestamp = nowIso();
  for (const upload of db.pdfInspections.expiredUploads(timestamp)) {
    try {
      const directory = pdfInspectionUploadDirectory(
        config.storageRoot,
        upload.id,
      );
      await removeInspectionDirectory(directory);
      await syncRemovedAncestors(directory, config.storageRoot);
      db.pdfInspections.deleteExpiredUpload(upload.id, timestamp);
    } catch {
      config.diagnostic?.({
        event: "renderer_worker.pdf_upload_cleanup_deferred",
      });
    }
  }
  db.pdfInspections.prune(timestamp);
  db.documentProbes.prune(timestamp);
  const probe = db.documentProbes.running();
  const recoverer = `${config.workerId}:document-probe-recovery`;
  if (
    probe?.lease_until &&
    probe.lease_until <= timestamp &&
    db.documentProbes.claimRecovery(probe, recoverer, timestamp)
  ) {
    try {
      await dockerStopVerified(rendererContainerName(probe.id, 0));
      await cleanup(config, probe.id);
      db.transaction(() => {
        if (lockdownGeneration(db) !== probe.lockdown_generation)
          db.documentProbes.requeue(probe.id, recoverer);
        else
          db.documentProbes.finish(
            probe.id,
            recoverer,
            "DOCUMENT_PROBE_INTERRUPTED",
            "failed",
          );
      });
    } catch {
      config.diagnostic?.({
        event: "renderer_worker.document_probe_recovery_deferred",
      });
    }
  }
  for (const stale of db.pdfInspections.stale(nowIso())) {
    const owner = `${config.workerId}:pdf-inspection-recovery`;
    if (
      !db.transaction(() =>
        db.pdfInspections.takeRecovery(stale, owner, nowIso()),
      )
    )
      continue;
    try {
      await dockerStopVerified(
        rendererContainerName(stale.id, 0, "inspection"),
      );
      await cleanup(config, stale.id);
      db.transaction(() => {
        if (!db.pdfInspections.owns(stale.id, owner, nowIso())) return;
        if (stale.upload_id !== null)
          rmSync(
            attachedResultPath(config.storageRoot, stale.upload_id, stale.id),
            { force: true },
          );
        if (lockdownGeneration(db) !== stale.lockdown_generation)
          return db.pdfInspections.requeue(stale.id, owner);
        db.pdfInspections.finish(stale.id, owner, {
          error: "PDF_INSPECTION_INTERRUPTED",
        });
      });
    } catch {
      config.diagnostic?.({
        event: "renderer_worker.pdf_inspection_recovery_deferred",
        jobId: stale.job_id,
      });
    }
  }
}

export async function processPdfInspection(
  db: RendererDatabase,
  config: WorkerConfig,
  request: PdfInspectionRow,
) {
  const work = paths(config, request.id),
    maxOutputBytes = Math.min(config.maxOutputBytes, 4 * 1024 * 1024);
  const policy = { retentionHours: config.artifactRetentionHours ?? 24 };
  const jobId = request.job_id;
  let lost = false,
    release: (() => void) | undefined;
  const owns = () =>
    !lost && db.pdfInspections.owns(request.id, config.workerId, nowIso());
  let renamedReport: string | undefined;
  let outcome: { json: string } | { uploaded: true } | { error: string };
  try {
    const upload = request.upload_id
      ? db.pdfInspections.upload(request.upload_id)
      : undefined;
    let path: string;
    let size: number;
    let artifact: ArtifactRow | undefined;
    if (jobId === null) {
      if (
        !upload ||
        upload.pdf_sha256 !== request.pdf_sha256 ||
        upload.size === null ||
        upload.expires_at <= nowIso() ||
        !owns()
      )
        throw new AppError(
          "PDF_UNAVAILABLE",
          "The attached PDF has expired or changed",
          410,
        );
      path = join(
        pdfInspectionUploadDirectory(config.storageRoot, upload.id),
        "original",
        "result.pdf",
      );
      size = upload.size;
    } else {
      const result = db.transaction(() => {
        const artifact = db.artifacts.getDownloadable(
          jobId,
          "result.pdf",
          policy,
        );
        if (
          !artifact ||
          artifact.id !== request.artifact_id ||
          artifact.sha256 !== request.pdf_sha256 ||
          !owns()
        )
          throw new AppError(
            "PDF_UNAVAILABLE",
            "The canonical PDF has expired or changed",
            410,
          );
        const lease = newId("inspection_download");
        db.artifacts.createLease({
          id: lease,
          jobId,
          artifactId: artifact.id,
          createdAt: nowIso(),
          expiresAt: new Date(
            Date.now() + ARTIFACT_DOWNLOAD_LEASE_MS,
          ).toISOString(),
        });
        return { artifact, lease };
      });
      artifact = result.artifact;
      release = protectArtifactDownloadLeases(
        db.artifacts,
        [result.lease],
        () => {
          lost = true;
        },
      );
      path = artifactStoragePath(config.storageRoot, artifact);
      size = artifact.size;
    }
    const info = await lstat(path);
    if (
      info.size !== size ||
      (await realpath(path)) !== path ||
      (await readArtifactSinglePass(path, "pdf", info)).sha256 !==
        request.pdf_sha256
    )
      throw new AppError("PDF_CHECKSUM_MISMATCH", "Stored PDF changed", 409);
    const space = await statfs(config.storageRoot);
    if (
      space.bavail * space.bsize <
      (config.minFreeStorageBytes ?? 5 * 1024 ** 3) + maxOutputBytes
    )
      throw new AppError(
        "INSUFFICIENT_STORAGE",
        "No PDF inspection working space",
        503,
      );
    await mkdir(work.input, { recursive: true, mode: 0o770 });
    await mkdir(work.output, { recursive: false, mode: 0o770 });
    if (!owns()) throw new Error("Inspection lease lost");
    const params =
      request.params_json === null
        ? null
        : pdfInspectionInputSchema.parse(JSON.parse(request.params_json));
    const sync = params && "direction" in params ? params : null;
    const crop = params && "width" in params ? params : null;
    const sheet = params && "pages" in params ? params : null;
    const paged =
      jobId !== null &&
      params === null &&
      request.inspector_version > PDF_INSPECTOR_VERSION;
    const structuredNavigation = paged && request.inspector_version >= 4;
    const documentMetadata =
      paged && request.inspector_version >= pdfMetadataInspectorVersion;
    const allowedPaths = new Set<string>();
    if (sync !== null) {
      if (jobId === null || artifact === undefined)
        throw new AppError(
          "SYNCTEX_UNAVAILABLE",
          "No source map for this PDF",
          410,
        );
      const job = db.jobs.get(jobId);
      const draft = db.drafts.isPreviewJob(jobId);
      const source =
        !draft && job?.source_id ? db.sources.get(job.source_id) : undefined;
      const map = db.artifacts.sourceMap(artifact);
      if (
        map === undefined ||
        map.size > 8 * 1024 ** 2 ||
        map.size < 1 ||
        (draft && !map.paths?.length)
      )
        throw new AppError(
          "SYNCTEX_UNAVAILABLE",
          "No source map for this PDF",
          410,
        );
      for (const sourcePath of source
        ? db.sources.paths(source)
        : (map.paths ?? []))
        allowedPaths.add(sourcePath);
      if (sync.direction === "source_to_pdf" && !allowedPaths.has(sync.path))
        throw new AppError(
          "SOURCE_FILE_NOT_FOUND",
          "Source file does not match this PDF",
          404,
        );
      const mapPath = join(dirname(path), "result.synctex.gz");
      const info = await lstat(mapPath);
      if (
        info.size !== map.size ||
        (await readArtifactSinglePass(mapPath, "synctex", info)).sha256 !==
          map.sha256
      )
        throw new AppError(
          "SYNCTEX_CHECKSUM_MISMATCH",
          "Stored SyncTeX map changed",
          409,
        );
    }
    const result = await runRendererStage(
      db,
      { ...config, maxOutputBytes },
      { id: request.id, lease_generation: 0, entrypoint: "main.tex" },
      work.input,
      work.output,
      {
        mode: "inspection",
        pdfDirectory: dirname(path),
        inspectionScript:
          sync !== null
            ? syncProgram
            : sheet !== null
              ? sheetProgram
              : crop === null
                ? inspect
                : pdfCropProgram(crop),
        ...(sheet === null
          ? {}
          : {
              inspectionArguments: sheetArguments(
                sheet,
                db.settings.previewLimits(),
              ),
            }),
        ...(sync === null ? {} : { inspectionArguments: syncArguments(sync) }),
        ...(paged
          ? {
              inspectionArguments: structuredNavigation
                ? [
                    "paged",
                    "navigation",
                    ...(documentMetadata ? ["metadata"] : []),
                  ]
                : ["paged"],
            }
          : {}),
      },
      documentMetadata
        ? db.pdfInspections.limits.PDF_INSPECTION_METADATA_TIMEOUT_MS
        : structuredNavigation
          ? db.pdfInspections.limits.PDF_INSPECTION_NAVIGATION_TIMEOUT_MS
          : db.pdfInspections.limits.PDF_INSPECTION_TIMEOUT_MS,
      { owns, generation: request.lockdown_generation },
    );
    if (sheet && (result.timedOut || result.exitCode === 124))
      throw new AppError(
        "PDF_SHEET_TIMEOUT",
        "Sheet exceeded the time limit",
        409,
      );
    if (result.timedOut || result.exitCode !== 0 || !owns())
      throw new AppError(
        "PDF_INSPECTION_FAILED",
        "PDF inspection did not finish",
        409,
      );
    const json = JSON.stringify(
      sync !== null
        ? await readSyncResult(work.output, sync, allowedPaths)
        : sheet !== null
          ? await readPdfSheet(work.output, sheet)
          : crop === null
            ? await readQualityReport(
                work.output,
                request.inspector_version,
                config.image,
                paged,
                structuredNavigation,
              )
            : await readPdfCrop(work.output, crop),
    );
    if (Buffer.byteLength(json) > savedInspectionBytes)
      throw new AppError(
        "PDF_INSPECTION_OUTPUT_LIMIT",
        "PDF inspection output exceeded its limit",
        409,
      );
    if (upload) {
      const report = attachedResultPath(
        config.storageRoot,
        upload.id,
        request.id,
      );
      // Recovery removes the work tree before removing an unpublished report.
      // A fenced attempt cannot reuse the next attempt's staging filename.
      const candidate = join(work.work, `${newId("report")}.json`);
      await writeFile(candidate, json, { flag: "wx", mode: 0o660 });
      await syncFile(candidate);
      if (!owns() || upload.expires_at <= nowIso())
        throw new AppError(
          "PDF_UNAVAILABLE",
          "The attached PDF has expired",
          410,
        );
      await rename(candidate, report);
      renamedReport = report;
      await syncPublishedAncestors(report, config.storageRoot);
      outcome = { uploaded: true };
    } else outcome = { json };
  } catch (error) {
    if (
      error instanceof RendererOutputUnavailable ||
      (error instanceof AppError && error.code === "LOCKDOWN")
    ) {
      if (owns()) {
        await cleanupUnavailableOutput(config, request.id);
        db.pdfInspections.requeue(request.id, config.workerId);
      }
      return;
    }
    if (error instanceof RendererCleanupDeferred) throw error;
    outcome = {
      error: error instanceof AppError ? error.code : "PDF_INSPECTION_FAILED",
    };
  } finally {
    release?.();
  }
  try {
    if (request.upload_id !== null && !owns()) return;
    await cleanup(config, request.id);
  } catch (error) {
    throw new RendererCleanupDeferred(
      "PDF inspection cleanup could not be verified",
      { cause: error },
    );
  }
  db.transaction(() => {
    if (!owns()) return;
    const stopped = lockdownGeneration(db) !== request.lockdown_generation;
    if (renamedReport && (stopped || "error" in outcome)) {
      // Hold the lease fence while unlinking this request's reusable name.
      try {
        rmSync(renamedReport, { force: true });
      } catch (error) {
        throw new RendererCleanupDeferred(
          "PDF inspection report cleanup could not be verified",
          { cause: error },
        );
      }
    }
    if (stopped) db.pdfInspections.requeue(request.id, config.workerId);
    else db.pdfInspections.finish(request.id, config.workerId, outcome);
  });
}

async function cleanupUnavailableOutput(
  config: WorkerConfig,
  requestId: string,
) {
  try {
    await cleanup(config, requestId);
  } catch (error) {
    throw new RendererCleanupDeferred(
      "Auxiliary output cleanup could not be verified",
      { cause: error },
    );
  }
}

export function documentProbeSource(input: DocumentProbe): string {
  const options = documentProbeSchema.parse(input);
  const preamble = [`\\documentclass{${options.documentClass}}`];
  const packages = new Set(options.packages);
  if (options.japanese) packages.add("luatexja");
  if (options.font)
    packages.add(options.japanese ? "luatexja-fontspec" : "fontspec");
  if (options.mathFont) packages.add("unicode-math");
  for (const pkg of packages) preamble.push(`\\usepackage{${pkg}}`);
  if (options.font)
    preamble.push(
      `\\${options.japanese ? "setmainjfont" : "setmainfont"}{${options.font}}`,
    );
  if (options.mathFont) preamble.push(`\\setmathfont{${options.mathFont}}`);
  return [
    ...preamble,
    "\\begin{document}",
    options.japanese
      ? "日本語の組版。 $x^2+1$"
      : "Document requirement sample. $x^2+1$",
    ...(options.engine === "lualatex" ? documentProbeFontsSource(options) : []),
    "\\end{document}",
    "",
  ].join("\n");
}

function documentProbeFontsSource(input: DocumentProbe) {
  return (input.fontFaces ?? []).map(
    ({ postScriptName, characters, math }, index) => {
      // Names match the restricted PostScript alphabet. Characters enter TeX and
      // Lua only as decimal code points, with -1 for non-isolated characters.
      const points = documentProbeCharacters(characters).map(
        ({ point, isolated }) => (isolated ? point : -1),
      );
      // Use luaotfload's raw OpenType metadata for this face. The scaled
      // font can have math parameters supplied by luaotfload features.
      const mathProbe =
        math === true
          ? `
    local raw = data.shared and data.shared.rawdata
    local metadata = raw and raw.metadata
    local mathReport = "U"
    if metadata and (data.format == "opentype" or data.format == "truetype") then
      if type(metadata.math) == "table" and next(metadata.math) then
        mathReport = "P"
      elseif metadata.math == nil then
        mathReport = "M"
      end
    end
    report = report .. ":" .. mathReport`
          : "";
      // A failed definition has no usable font record. The empty log argument
      // ends the marker line before TeX can append shipout output.
      return String.raw`\par\begingroup
\suppressfontnotfounderror=1
\font\DocumentProbeFont={name:${postScriptName}} at 10pt\relax
\noindent\hbox{\directlua{
  local id = font.id("DocumentProbeFont")
  local data = id and id > 0 and font.getfont(id)
  local report = "U"
  if not data then
    report = "F"
  elseif data.psname == "${postScriptName}" then
    report = "L"
    for _, point in ipairs({${points.join(",")}}) do
      local entry = data.characters[point]
      if point < 0 then
        report = report .. "U"
      elseif not entry or entry.index == 0 then
        report = report .. "M"
      elseif entry.commands or not entry.index then
        report = report .. "U"
      else
        local glyph = node.new("glyph")
        glyph.font = id
        glyph.char = point
        local box = node.hpack(glyph)
        node.write(box)
        report = report .. "G"
      end
    end${mathProbe}
  end
  texio.write_nl("log", "${documentProbeFontMarker} ${index} " .. report, "")
}}\par\endgroup`;
    },
  );
}

async function compiledProbeCode(
  input: DocumentProbe,
  output: string,
  maxBytes: number,
) {
  if (input.engine !== "lualatex" || !input.fontFaces)
    return "DOCUMENT_PROBE_COMPILED";
  // Read the final TeX pass. The aggregate compile log can include earlier passes.
  const log = await readBoundedText(
    join(output, "main.log"),
    maxBytes,
    "",
  ).catch(() => "");
  const marker = new RegExp(
    `^${documentProbeFontMarker} ([0-3]) ([FU]|L[GMU]{0,32}(?::[PMU])?)\\r?$`,
    "gm",
  );
  const reports = new Map<number, string>();
  for (const [, index, report] of log.matchAll(marker)) {
    const face = Number(index);
    if (report) reports.set(face, reports.has(face) ? "U" : report);
  }
  return (
    documentProbeFontReportPrefix +
    input.fontFaces.map((_, index) => reports.get(index) ?? "U").join(",")
  );
}

async function probeCompileFailure(
  output: string,
  maxOutputBytes: number,
  engine: DocumentProbe["engine"],
) {
  const log = await readBoundedText(
    join(output, "compile.log"),
    maxOutputBytes,
    "",
  ).catch(() => "");
  // Dependencies can emit these errors. Evidence applies to the synthetic run
  // as a whole, including transitive imports.
  const diagnostics = log.replace(/\r?\n\(fontspec\)[ \t]*/g, " ");
  if (
    engine !== "lualatex" &&
    /^(?:[^\r\n]+:\d+: |! )?Package luatexja-core Error: This package requires Lua\(HB\)\(La\)TeX\./m.test(
      diagnostics,
    )
  )
    return "DOCUMENT_PROBE_INCOMPATIBLE_ENGINE";
  if (
    engine !== "lualatex" &&
    engine !== "xelatex" &&
    /^(?:[^\r\n]+:\d+: |! )?(?:Fatal )?Package fontspec Error: +The fontspec package requires either XeTeX or[ \t\r\n]+LuaTeX(?: to function)?\./m.test(
      diagnostics,
    )
  )
    return "DOCUMENT_PROBE_INCOMPATIBLE_ENGINE";
  if (
    /^(?:[^\r\n]+:\d+: |! )?LaTeX Error: File [`'][^'\r\n]+\.(?:cls|sty)' not found\./m.test(
      diagnostics,
    )
  )
    return "DOCUMENT_PROBE_MISSING_IMPORT";
  if (
    /^(?:[^\r\n]+:\d+: |! )?(?:Fatal )?Package fontspec Error: +The font "[^"\r\n]+" +cannot be found/m.test(
      diagnostics,
    )
  )
    return "DOCUMENT_PROBE_LOAD_FAILED";
  return "DOCUMENT_PROBE_DID_NOT_COMPILE";
}

export async function processDocumentProbe(
  db: RendererDatabase,
  config: WorkerConfig,
  request: DocumentProbeRow,
) {
  const work = paths(config, request.id);
  const owns = () =>
    db.documentProbes.owns(request.id, config.workerId, nowIso());
  let code = "DOCUMENT_PROBE_FAILED";
  let status: "ready" | "failed" = "failed";
  try {
    if (request.runtime_image !== config.image)
      throw new AppError(
        "DOCUMENT_PROBE_RUNTIME_CHANGED",
        "The active Runtime changed",
        409,
      );
    const stored = JSON.parse(request.input_json) as {
      checkerVersion?: number;
      input?: unknown;
    } | null;
    if (stored?.checkerVersion !== DOCUMENT_CHECKER_VERSION)
      throw new AppError(
        "DOCUMENT_PROBE_CHECKER_CHANGED",
        "The document checker version changed",
        409,
      );
    const input = documentProbeSchema.parse(stored.input);
    const maxOutputBytes = Math.min(config.maxOutputBytes, 4 * 1024 * 1024);
    const space = await statfs(config.storageRoot);
    if (
      space.bavail * space.bsize <
      (config.minFreeStorageBytes ?? 5 * 1024 ** 3) + maxOutputBytes
    )
      throw new AppError(
        "INSUFFICIENT_STORAGE",
        "No document probe working space",
        503,
      );
    await mkdir(work.input, { recursive: true, mode: 0o770 });
    await mkdir(work.output, { mode: 0o770 });
    await writeFile(join(work.input, "main.tex"), documentProbeSource(input), {
      flag: "wx",
      mode: 0o640,
    });
    if (!owns()) throw new Error("Document probe lease lost");
    const execution = await runRendererStage(
      db,
      { ...config, maxOutputBytes },
      {
        id: request.id,
        lease_generation: 0,
        entrypoint: "main.tex",
        engine: input.engine,
      },
      work.input,
      work.output,
      { mode: "pdf", outputs: ["pdf"], deferFirstPreview: true },
      30_000,
      { owns, generation: request.lockdown_generation },
    );
    if (!owns()) throw new Error("Document probe lease lost");
    const result = classifyRenderResult(execution.exitCode, execution.timedOut);
    if (result.status === "timeout") {
      code = "DOCUMENT_PROBE_TIMEOUT";
    } else if (result.status === "failed") {
      code =
        result.errorCode === "LATEX_COMPILE_FAILED"
          ? execution.exitCode < 125
            ? await probeCompileFailure(
                work.output,
                maxOutputBytes,
                input.engine,
              )
            : "DOCUMENT_PROBE_DID_NOT_COMPILE"
          : (result.errorCode ?? "DOCUMENT_PROBE_FAILED");
    } else {
      const pdf = join(work.output, "result.pdf");
      await readArtifactSinglePass(pdf, "pdf", await lstat(pdf));
      code = await compiledProbeCode(input, work.output, maxOutputBytes);
      status = "ready";
    }
  } catch (error) {
    if (
      error instanceof RendererOutputUnavailable ||
      (error instanceof AppError && error.code === "LOCKDOWN")
    ) {
      if (owns()) {
        await cleanupUnavailableOutput(config, request.id);
        db.documentProbes.requeue(request.id, config.workerId);
      }
      return;
    }
    if (error instanceof RendererCleanupDeferred) throw error;
    if (error instanceof AppError) code = error.code;
  }
  try {
    await cleanup(config, request.id);
  } catch (error) {
    throw new RendererCleanupDeferred(
      "Document probe cleanup could not be verified",
      { cause: error },
    );
  }
  db.transaction(() => {
    if (lockdownGeneration(db) !== request.lockdown_generation)
      db.documentProbes.requeue(request.id, config.workerId);
    else db.documentProbes.finish(request.id, config.workerId, code, status);
  });
}
