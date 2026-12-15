import type { AdminRenderMessage } from "./admin-render-messages.js";
import { UploadDiagnostic, type UploadMessages } from "./upload-messages.js";
import { storageDiagnosticsPreference } from "@latex-renderer/contracts/storage-diagnostics";
import {
  describeHostResourceWait,
  type HostResourceWaitMessage,
} from "@latex-renderer/contracts/host-resource-wait";
import type {
  JobResponse,
  JobRetryResponse,
  RenderEngine,
  RenderOutput,
} from "@latex-renderer/contracts";
import {
  DEFAULT_RESOURCE_LIMITS,
  type ResourceLimits,
} from "@latex-renderer/shared/resource-limits";
import {
  SourceZipWriter,
  sortZipFiles,
  zipPath,
} from "@latex-renderer/shared/source-zip";

export function readSourceLimits(value: unknown): Readonly<ResourceLimits> {
  if (typeof value !== "object" || value === null)
    return DEFAULT_RESOURCE_LIMITS;
  const limits = value as Partial<ResourceLimits>;
  if (
    Object.keys(DEFAULT_RESOURCE_LIMITS).every((key) => {
      const limit = limits[key as keyof ResourceLimits];
      return (
        typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0
      );
    })
  )
    return limits as ResourceLimits;
  return DEFAULT_RESOURCE_LIMITS;
}

const JOB_ID_PATTERN = /^job_[a-f0-9]{32}$/;
export const JOB_STATUSES = [
  "reserved",
  "uploading",
  "queued",
  "validating",
  "running",
  "succeeded",
  "failed",
  "timeout",
  "canceled",
  "rejected",
  "deleting",
  "deleted",
  "expired",
] as const;
const TERMINAL_JOB_STATUSES = new Set<string>([
  "succeeded",
  "failed",
  "timeout",
  "canceled",
  "rejected",
  "deleted",
  "expired",
]);

export interface ZipInspection {
  entries: number;
  files: number;
  mainTex: true;
}
export interface ZipCandidateInspection {
  entries: number;
  files: number;
  texFiles: string[];
  hasMainTex: boolean;
}

export interface BrowserSourceTicket {
  sourceId: string;
  uploadRequired: boolean;
  uploadTicket?: string;
  uploadUrl?: string;
  expiresAt: string;
}
export interface BrowserSourceRenderTicket {
  jobId: string;
  jobTicket: string;
  expiresAt: string;
}
export interface BrowserSourceRef {
  sourceRef: string;
  expiresAt: string;
}

export interface BrowserRenderTicket {
  jobId: string;
  uploadTicket: string;
  jobTicket: string;
  uploadUrl: string;
  expiresAt: string;
}

export interface AdminRenderTarget {
  apiKeyId: string;
  apiKeyName: string;
  serviceAccountId: string;
  serviceAccountName: string;
  userId: string;
  userLabel: string;
}

export interface BrowserJobArtifact {
  type: string;
  relativePath: string;
  size: number;
  sha256: string;
  createdAt: string;
  downloadUrl: string;
}

export interface BrowserJobStatus {
  id: string;
  status: (typeof JOB_STATUSES)[number];
  errorCode: string | null;
  errorMessage: string | null;
  retentionExpiresAt: string | null;
  artifacts: BrowserJobArtifact[];
  previews: BrowserJobArtifact[];
  previewPageCount?: number;
  previewRecovery?: NonNullable<JobResponse["previewRecovery"]>;
  engine?: string;
  runtimeDigest?: string;
  previousRuntimeDigest?: string;
  sourceId?: string | null;
  entrypoint?: string;
  stages?: import("@latex-renderer/contracts").JobStages;
}

export function resourceWaitLabel(
  job: Pick<BrowserJobStatus, "status" | "errorCode" | "errorMessage">,
  template: (key: HostResourceWaitMessage) => string,
  locale: string,
): string {
  if (job.status !== "queued" || job.errorCode !== "HOST_RESOURCE_WAIT")
    return "";
  return ` — ${describeHostResourceWait(job.errorMessage, template, locale)}`;
}

export type RenderFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export function fetchRenderCapabilities(
  fetcher: RenderFetch = globalThis.fetch,
): Promise<unknown> {
  return fetcher("/app/api/v1/environment", {
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
  }).then(responseJson);
}

export function populateRenderEngines(
  select: HTMLSelectElement,
  capabilities: unknown,
): ReadonlyMap<string, boolean> {
  const { engines, engineOutputs } = capabilities as {
    engines?: RenderEngine[];
    engineOutputs?: Array<{ engine: RenderEngine; svg: boolean }>;
  };
  const listed = new Set(Array.from(select.options, (option) => option.value));
  for (const engine of new Set(engines ?? [])) {
    if (!listed.has(engine)) select.add(new Option(engine, engine));
  }
  return new Map(engineOutputs?.map(({ engine, svg }) => [engine, svg]));
}

export async function runBoundedBatch<T>(
  items: readonly T[],
  limit: number,
  operation: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error("並列数が不正です。");
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (item === undefined) return;
      await operation(item, index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
}

export function inspectZip(bytes: Uint8Array): ZipInspection {
  const inspected = inspectZipCandidates(bytes);
  if (!inspected.hasMainTex)
    throw UploadDiagnostic.create("zipRootMain");
  return { entries: inspected.entries, files: inspected.files, mainTex: true };
}

export function inspectZipCandidates(
  bytes: Uint8Array,
  limits: Readonly<ResourceLimits> = DEFAULT_RESOURCE_LIMITS,
): ZipCandidateInspection {
  if (bytes.byteLength > limits.maxUploadBytes)
    throw UploadDiagnostic.create("zipSize", { limit: limits.maxUploadBytes });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const uint16 = (offset: number): number => {
    if (offset < 0 || offset + 2 > view.byteLength)
      throw UploadDiagnostic.create("zipTruncated");
    return view.getUint16(offset, true);
  };
  const uint32 = (offset: number): number => {
    if (offset < 0 || offset + 4 > view.byteLength)
      throw UploadDiagnostic.create("zipTruncated");
    return view.getUint32(offset, true);
  };
  const signature = (offset: number, expected: number): boolean =>
    offset >= 0 && offset + 4 <= view.byteLength && uint32(offset) === expected;

  if (bytes.byteLength < 22)
    throw UploadDiagnostic.create("zipInvalid");
  const minimum = Math.max(0, bytes.byteLength - 65_557);
  let eocd = -1;
  for (let offset = bytes.byteLength - 22; offset >= minimum; offset -= 1) {
    if (
      signature(offset, 0x06054b50) &&
      offset + 22 + uint16(offset + 20) === bytes.byteLength
    ) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw UploadDiagnostic.create("zipDirectory");

  const disk = uint16(eocd + 4);
  const directoryDisk = uint16(eocd + 6);
  const entriesOnDisk = uint16(eocd + 8);
  const entries = uint16(eocd + 10);
  const directorySize = uint32(eocd + 12);
  const directoryOffset = uint32(eocd + 16);
  if (disk !== 0 || directoryDisk !== 0 || entriesOnDisk !== entries) {
    throw UploadDiagnostic.create("zipSplit");
  }
  if (
    entries === 0xffff ||
    directorySize === 0xffffffff ||
    directoryOffset === 0xffffffff
  ) {
    throw UploadDiagnostic.create("zip64");
  }
  if (entries > limits.maxZipEntries)
    throw UploadDiagnostic.create("zipEntries", { limit: limits.maxZipEntries });
  const directoryEnd = directoryOffset + directorySize;
  if (directoryEnd > eocd || directoryEnd > bytes.byteLength) {
    throw UploadDiagnostic.create("zipDirectory");
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let cursor = directoryOffset;
  let files = 0,
    extractedBytes = 0;
  let mainTex = false;
  const texFiles: string[] = [];
  for (let index = 0; index < entries; index += 1) {
    if (!signature(cursor, 0x02014b50) || cursor + 46 > directoryEnd) {
      throw UploadDiagnostic.create("zipEntryUnreadable");
    }
    const flags = uint16(cursor + 8);
    if ((flags & 0x1) !== 0) throw UploadDiagnostic.create("zipEncrypted");
    const nameLength = uint16(cursor + 28);
    const extraLength = uint16(cursor + 30);
    const commentLength = uint16(cursor + 32);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > directoryEnd)
      throw UploadDiagnostic.create("zipTruncated");
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    if ((flags & 0x800) === 0 && nameBytes.some((value) => value > 0x7f)) {
      throw UploadDiagnostic.create("zipNameEncoding");
    }
    let name: string;
    try {
      name = decoder.decode(nameBytes);
    } catch {
      throw UploadDiagnostic.create("zipNameEncoding");
    }
    if (!name.endsWith("/")) {
      files += 1;
      if (files > limits.maxFileCount)
        throw UploadDiagnostic.create("fileCount", { limit: limits.maxFileCount });
      const fileBytes = uint32(cursor + 24);
      if (fileBytes > limits.maxUploadBytes)
        throw UploadDiagnostic.create("zipMemberSize", { limit: limits.maxUploadBytes });
      extractedBytes += fileBytes;
      if (extractedBytes > limits.maxExtractedBytes)
        throw UploadDiagnostic.create("zipExpandedSize", { limit: limits.maxExtractedBytes });
      if (name === "main.tex") mainTex = true;
      if (name.toLowerCase().endsWith(".tex"))
        // The extractor preserves ZIP spelling. Normalize only duplicate keys,
        // never an entrypoint subsequently sent back to the server.
        texFiles.push(name);
    }
    cursor = next;
  }
  if (cursor !== directoryEnd)
    throw UploadDiagnostic.create("zipDirectory");
  if (texFiles.length === 0) throw UploadDiagnostic.create("noTex");
  return { entries, files, texFiles, hasMainTex: mainTex };
}

type BrowserZipFile = { name: string; bytes: Uint8Array };
type ArchiveLimit = { maxBytes: number; error: () => Error };
const sourceFileReadSize = 1024 * 1024;

export function zipSingleTex(
  bytes: Uint8Array,
  limit?: ArchiveLimit,
): Uint8Array<ArrayBuffer> {
  return zipSourceFiles([{ name: "main.tex", bytes }], 1, limit);
}

export function zipSourceFiles(
  files: readonly BrowserZipFile[],
  maxFiles = 100,
  limit?: ArchiveLimit,
): Uint8Array<ArrayBuffer> {
  return zipBrowserFiles(files, maxFiles, true, limit);
}

export function zipStoredFiles(
  files: readonly BrowserZipFile[],
  maxFiles = 100,
): Uint8Array {
  return zipBrowserFiles(files, maxFiles, false);
}

function zipBrowserFiles(
  files: readonly BrowserZipFile[],
  maxFiles: number,
  compress: boolean,
  limit?: ArchiveLimit,
): Uint8Array<ArrayBuffer> {
  const writer = browserZipWriter(files.length, maxFiles, limit);
  const entries = compress
    ? sortZipFiles(files, (file) => file.name)
    : files.map((file) => ({ file, name: zipPath(file.name) }));
  const chunks: Uint8Array[] = [];
  for (const { file, name } of entries) {
    checkZipEntryName(name);
    const member = writer.member(compress);
    member.push(file.bytes);
    for (const chunk of writer.add(name, member)) chunks.push(chunk);
  }
  return finishBrowserZip(writer, chunks);
}

function browserZipWriter(
  count: number,
  maxFiles: number,
  limit?: ArchiveLimit,
): SourceZipWriter {
  const entryLimit = Math.min(maxFiles, 65_534);
  if (count === 0 || count > entryLimit)
    throw UploadDiagnostic.create("zipPackCount", { limit: entryLimit });
  return new SourceZipWriter(
    Math.min(limit?.maxBytes ?? 0xfffffffe, 0xfffffffe),
    limit?.error ?? (() => UploadDiagnostic.create("zipPackFile")),
  );
}

function checkZipEntryName(name: Uint8Array): void {
  if (name.length === 0 || name.length > 0xffff)
    throw UploadDiagnostic.create("zipPackFile");
}

async function zipSelectedFiles(
  files: readonly { name: string; size: number; file: File }[],
  maxFiles: number,
  limit: ArchiveLimit,
  isCurrent: () => boolean,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const writer = browserZipWriter(files.length, maxFiles, limit);
  const chunks: Uint8Array[] = [];
  for (const { file: entry, name } of sortZipFiles(files, (item) => item.name)) {
    checkZipEntryName(name);
    const member = writer.member();
    const { file, size } = entry;
    if (size === 0) {
      // Missing file metadata can also yield size zero. Read the original File.
      const reader = file.stream().getReader();
      try {
        const { done } = await reader.read();
        if (!done) {
          await reader.cancel();
          throw UploadDiagnostic.create("zipPackFile");
        }
      } finally {
        reader.releaseLock();
      }
      if (!isCurrent()) return;
    }
    for (let offset = 0; offset < size; offset += sourceFileReadSize) {
      // The writer splits these reads into the canonical 64 KiB DEFLATE blocks.
      const block = await file
        .slice(offset, offset + sourceFileReadSize)
        .arrayBuffer();
      if (!isCurrent()) return;
      member.push(new Uint8Array(block));
    }
    for (const chunk of writer.add(name, member)) chunks.push(chunk);
  }
  return finishBrowserZip(writer, chunks);
}

function finishBrowserZip(
  writer: SourceZipWriter,
  chunks: Uint8Array[],
): Uint8Array<ArrayBuffer> {
  for (const chunk of writer.finish()) chunks.push(chunk);
  const result = new Uint8Array(
    chunks.reduce((size, chunk) => size + chunk.length, 0),
  );
  let cursor = 0;
  for (const chunk of chunks) {
    result.set(chunk, cursor);
    cursor += chunk.length;
  }
  return result;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // Web Crypto accepts ArrayBuffer views and snapshots their bytes itself.
  const input =
    bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}

export function parseRenderTicket(
  value: unknown,
  expectedOrigin: string,
): BrowserRenderTicket {
  if (typeof value !== "object" || value === null)
    throw new Error("Ticket応答の形式が不正です。");
  const record = value as Record<string, unknown>;
  const jobId = record.jobId;
  const uploadTicket = record.uploadTicket;
  const jobTicket = record.jobTicket;
  const uploadUrl = record.uploadUrl;
  const expiresAt = record.expiresAt;
  if (
    typeof jobId !== "string" ||
    !JOB_ID_PATTERN.test(jobId) ||
    typeof uploadTicket !== "string" ||
    uploadTicket.length < 16 ||
    typeof jobTicket !== "string" ||
    jobTicket.length < 16 ||
    typeof uploadUrl !== "string" ||
    typeof expiresAt !== "string" ||
    !Number.isFinite(Date.parse(expiresAt))
  ) {
    throw new Error("Ticket応答の形式が不正です。");
  }
  const url = new URL(uploadUrl);
  const expected = new URL(
    `/api/v1/jobs/${encodeURIComponent(jobId)}/source`,
    expectedOrigin,
  );
  if (
    url.origin !== expected.origin ||
    url.pathname !== expected.pathname ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error("ZIP送信先が公開Renderer APIと一致しません。");
  }
  return {
    jobId,
    uploadTicket,
    jobTicket,
    uploadUrl: url.toString(),
    expiresAt,
  };
}

export function parseJobStatus(
  value: unknown,
  expectedJobId: string,
): BrowserJobStatus {
  if (typeof value !== "object" || value === null)
    throw new Error("ジョブ応答の形式が不正です。");
  const record = value as Record<string, unknown>;
  const retentionExpiresAt = record.retentionExpiresAt;
  if (
    record.id !== expectedJobId ||
    typeof record.status !== "string" ||
    !JOB_STATUSES.includes(record.status as (typeof JOB_STATUSES)[number]) ||
    !(record.errorCode === null || typeof record.errorCode === "string") ||
    !(
      record.errorMessage === null || typeof record.errorMessage === "string"
    ) ||
    !(
      retentionExpiresAt === null ||
      (typeof retentionExpiresAt === "string" &&
        Number.isFinite(Date.parse(retentionExpiresAt)))
    ) ||
    !Array.isArray(record.artifacts) ||
    !Array.isArray(record.previews)
  ) {
    throw new Error("ジョブ応答の形式が不正です。");
  }
  const artifacts = record.artifacts.map((artifact) =>
    parseJobArtifact(artifact, expectedJobId, false),
  );
  const previews = record.previews.map((artifact) =>
    parseJobArtifact(artifact, expectedJobId, true),
  );
  if (
    record.previewPageCount !== undefined &&
    (typeof record.previewPageCount !== "number" ||
      !Number.isInteger(record.previewPageCount) ||
      record.previewPageCount < 1 ||
      record.previewPageCount > 100)
  )
    throw new Error("プレビューページ数が不正です。");
  let previewRecovery: BrowserJobStatus["previewRecovery"];
  if (record.previewRecovery !== undefined) {
    if (
      typeof record.previewRecovery !== "object" ||
      record.previewRecovery === null
    )
      throw new Error("プレビュー再試行の形式が不正です。");
    const { page, state, errorCode, retryable, retryUrl } =
      record.previewRecovery as Record<string, unknown>;
    const expectedRetryUrl = retryable
      ? `/api/v1/jobs/${expectedJobId}/previews/page-1.png`
      : null;
    if (
      page !== 1 ||
      (state !== "missing" && state !== "failed") ||
      (errorCode !== null && typeof errorCode !== "string") ||
      typeof retryable !== "boolean" ||
      retryUrl !== expectedRetryUrl
    )
      throw new Error("プレビュー再試行の形式が不正です。");
    previewRecovery = {
      page,
      state,
      errorCode,
      retryable,
      retryUrl: expectedRetryUrl,
    };
  }
  let stages: BrowserJobStatus["stages"];
  if (record.stages !== undefined) {
    const value = record.stages;
    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw new Error("出力ステージの形式が不正です。");
    const raw = value as Record<string, unknown>;
    for (const key of ["pdf", "svg"] as const) {
      const entry = raw[key];
      if (typeof entry !== "object" || entry === null || Array.isArray(entry))
        throw new Error("出力ステージの形式が不正です。");
      const s = entry as Record<string, unknown>;
      if (
        typeof s.status !== "string" ||
        ![
          "not_requested",
          "queued",
          "running",
          "succeeded",
          "failed",
          "timeout",
          "canceled",
          "skipped",
        ].includes(s.status) ||
        !(
          s.completedAt === null ||
          (typeof s.completedAt === "string" &&
            Number.isFinite(Date.parse(s.completedAt)))
        ) ||
        !(s.errorCode === null || typeof s.errorCode === "string") ||
        !(s.errorMessage === null || typeof s.errorMessage === "string")
      )
        throw new Error("出力ステージの形式が不正です。");
    }
    const pdf = raw.pdf as Record<string, unknown>,
      svg = raw.svg as Record<string, unknown>;
    if (
      !(
        pdf.sha256 === null ||
        (typeof pdf.sha256 === "string" && /^[a-f0-9]{64}$/.test(pdf.sha256))
      ) ||
      typeof svg.attempt !== "number" ||
      !Number.isInteger(svg.attempt) ||
      svg.attempt < 1 ||
      svg.attempt > 8
    )
      throw new Error("出力ステージの形式が不正です。");
    stages = value as NonNullable<BrowserJobStatus["stages"]>;
  }
  return {
    id: expectedJobId,
    status: record.status as BrowserJobStatus["status"],
    errorCode: record.errorCode,
    errorMessage: record.errorMessage,
    retentionExpiresAt,
    artifacts,
    previews,
    ...(record.previewPageCount === undefined
      ? {}
      : { previewPageCount: record.previewPageCount }),
    ...(previewRecovery && { previewRecovery }),
    ...(stages === undefined ? {} : { stages }),
    ...(typeof record.engine === "string" ? { engine: record.engine } : {}),
    ...(typeof record.runtimeDigest === "string" &&
    /^sha256:[a-f0-9]{64}$/.test(record.runtimeDigest)
      ? { runtimeDigest: record.runtimeDigest }
      : {}),
    ...(typeof record.previousRuntimeDigest === "string" &&
    /^sha256:[a-f0-9]{64}$/.test(record.previousRuntimeDigest)
      ? { previousRuntimeDigest: record.previousRuntimeDigest }
      : {}),
  };
}

export function parseJobArtifact(
  value: unknown,
  jobId: string,
  preview: boolean,
): BrowserJobArtifact {
  if (typeof value !== "object" || value === null)
    throw new Error("成果物情報の形式が不正です。");
  const record = value as Record<string, unknown>;
  const relativePath = record.relativePath;
  const type = record.type;
  const downloadUrl = record.downloadUrl;
  if (
    typeof type !== "string" ||
    type.length === 0 ||
    typeof relativePath !== "string" ||
    relativePath.length === 0 ||
    typeof record.size !== "number" ||
    !Number.isInteger(record.size) ||
    record.size < 0 ||
    typeof record.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(record.sha256) ||
    typeof record.createdAt !== "string" ||
    !Number.isFinite(Date.parse(record.createdAt)) ||
    typeof downloadUrl !== "string"
  ) {
    throw new Error("成果物情報の形式が不正です。");
  }
  let expectedUrl: string;
  if (preview) {
    if (
      type !== "preview" ||
      !/^previews\/page-[0-9]{1,3}\.png$/.test(relativePath)
    )
      throw new Error("プレビュー情報の形式が不正です。");
    expectedUrl = `/api/v1/jobs/${encodeURIComponent(jobId)}/previews/${encodeURIComponent(relativePath.slice("previews/".length))}`;
  } else {
    const flat =
        ["pdf", "log", "errors", "dependencies"].includes(type) &&
        /^(?:result\.pdf|compile\.log|errors\.json|dependencies\.json)$/.test(
          relativePath,
        ),
      svgManifest =
        type === "svg_manifest" && relativePath === "svg/manifest.json",
      svgObject =
        type === "svg" &&
        /^svg\/objects\/(?:math|tikz)-[0-9]{6}\.svg$/.test(relativePath),
      svgDiagnostic =
        (type === "log" && relativePath === "svg/compile.log") ||
        (type === "errors" && relativePath === "svg/errors.json") ||
        (type === "dependencies" && relativePath === "svg/dependencies.json");
    if (!flat && !svgManifest && !svgObject && !svgDiagnostic)
      throw new Error("成果物情報の形式が不正です。");
    expectedUrl = `/api/v1/jobs/${encodeURIComponent(jobId)}/artifacts/${relativePath.split("/").map(encodeURIComponent).join("/")}`;
  }
  if (downloadUrl !== expectedUrl)
    throw new Error("成果物URLが対象ジョブと一致しません。");
  return {
    type,
    relativePath,
    size: record.size,
    sha256: record.sha256,
    createdAt: record.createdAt,
    downloadUrl,
  };
}

export function storageDiagnosticMessage(
  message: string,
  details: unknown,
): string {
  if (typeof details !== "object" || details === null) return message;
  const { storageUsage, storageGuidance } = details as Record<string, unknown>;
  return [message, storageUsage, storageGuidance]
    .filter((text) => typeof text === "string" && text.length > 0)
    .join(" ");
}

export async function responseError(response: Response): Promise<Error> {
  let code = "HTTP_ERROR";
  let message = `サーバーがHTTP ${response.status}を返しました。`;
  try {
    const value = (await response.json()) as unknown;
    if (typeof value === "object" && value !== null && "error" in value) {
      const error = (value as { error?: unknown }).error;
      if (typeof error === "object" && error !== null) {
        const record = error as Record<string, unknown>;
        if (typeof record.code === "string") code = record.code;
        if (typeof record.message === "string") message = record.message;
        message = storageDiagnosticMessage(message, record.details);
      }
    }
  } catch {
    // Keep the status-only message for non-JSON responses.
  }
  const error = new Error(`${code}: ${message}`) as Error & {
    code?: string;
    status?: number;
    retryAfterMs?: number;
  };
  error.code = code;
  error.status = response.status;
  const retryAfter = response.headers.get("Retry-After");
  if (code === "ZIP_INTAKE_BUSY" && response.status === 503 && retryAfter) {
    const ms = /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1_000
      : Date.parse(retryAfter) - Date.now();
    if (ms >= 0 && ms <= 2_147_483_647) error.retryAfterMs = ms;
  }
  return error;
}

async function responseJson(response: Response): Promise<unknown> {
  if (!response.ok) throw await responseError(response);
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new Error("サーバー応答をJSONとして読み取れません。");
  }
}

function parseAdminRenderTargets(value: unknown): AdminRenderTarget[] {
  if (
    typeof value !== "object" ||
    value === null ||
    !("items" in value) ||
    !Array.isArray((value as { items?: unknown }).items)
  )
    throw new Error("レンダリング候補の応答形式が不正です。");
  return (value as { items: unknown[] }).items.map((item) => {
    if (typeof item !== "object" || item === null)
      throw new Error("レンダリング候補の応答形式が不正です。");
    const row = item as Record<string, unknown>;
    for (const key of [
      "apiKeyId",
      "apiKeyName",
      "serviceAccountId",
      "serviceAccountName",
      "userId",
      "userLabel",
    ] as const)
      if (typeof row[key] !== "string" || row[key].length === 0)
        throw new Error("レンダリング候補の応答形式が不正です。");
    return row as unknown as AdminRenderTarget;
  });
}

export async function fetchAdminRenderTargets(
  fetcher: RenderFetch,
  origin: string,
): Promise<{
  items: AdminRenderTarget[];
  sourceLimits: Readonly<ResourceLimits>;
}> {
  const response = await fetcher(
    new URL("/admin/api/v1/jobs/render-targets", origin),
    {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      headers: { "Cache-Control": "no-store", Pragma: "no-cache" },
    },
  );
  const value = await responseJson(response);
  return {
    items: parseAdminRenderTargets(value),
    sourceLimits: readSourceLimits(
      (value as { sourceLimits?: unknown }).sourceLimits,
    ),
  };
}

export async function createAdminRenderTicket(
  fetcher: RenderFetch,
  origin: string,
  apiKeyId: string,
  size: number,
  sha256: string,
  idempotencyKey: string,
  csrfToken: string,
  outputs: ("pdf" | "svg")[] = ["pdf"],
): Promise<BrowserRenderTicket> {
  const response = await fetcher(
    new URL("/admin/api/v1/jobs/render-tickets", origin),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({ apiKeyId, size, sha256, outputs }),
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      referrerPolicy: "no-referrer",
    },
  );
  return parseRenderTicket(await responseJson(response), origin);
}

export function parseSourceTicket(
  value: unknown,
  expectedOrigin: string,
): BrowserSourceTicket {
  if (typeof value !== "object" || value === null)
    throw new Error("Source応答の形式が不正です。");
  const row = value as Record<string, unknown>;
  if (
    typeof row.sourceId !== "string" ||
    !/^source_[a-f0-9]{32}$/.test(row.sourceId) ||
    typeof row.uploadRequired !== "boolean" ||
    typeof row.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(row.expiresAt))
  )
    throw new Error("Source応答の形式が不正です。");
  if (!row.uploadRequired)
    return {
      sourceId: row.sourceId,
      uploadRequired: false,
      expiresAt: row.expiresAt,
    };
  if (
    typeof row.uploadTicket !== "string" ||
    row.uploadTicket.length < 16 ||
    typeof row.uploadUrl !== "string"
  )
    throw new Error("Source応答の形式が不正です。");
  const url = new URL(row.uploadUrl),
    expected = new URL(
      `/api/v1/sources/${encodeURIComponent(row.sourceId)}/content`,
      expectedOrigin,
    );
  if (
    url.origin !== expected.origin ||
    url.pathname !== expected.pathname ||
    url.search !== "" ||
    url.hash !== "" ||
    url.username !== "" ||
    url.password !== ""
  )
    throw new Error("ZIP送信先が公開Renderer APIと一致しません。");
  return {
    sourceId: row.sourceId,
    uploadRequired: true,
    uploadTicket: row.uploadTicket,
    uploadUrl: url.toString(),
    expiresAt: row.expiresAt,
  };
}

export async function createAdminSourceTicket(
  fetcher: RenderFetch,
  origin: string,
  apiKeyId: string,
  size: number,
  sha256: string,
  idempotencyKey: string,
  csrfToken: string,
): Promise<BrowserSourceTicket> {
  const response = await fetcher(
    new URL("/admin/api/v1/jobs/source-tickets", origin),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({ apiKeyId, size, sha256 }),
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      referrerPolicy: "no-referrer",
    },
  );
  return parseSourceTicket(await responseJson(response), origin);
}

export async function createAdminSourceRef(
  fetcher: RenderFetch,
  origin: string,
  apiKeyId: string,
  sourceId: string,
  csrfToken: string,
): Promise<BrowserSourceRef> {
  const response = await fetcher(
      new URL("/admin/api/v1/jobs/source-refs", origin),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({ apiKeyId, sourceId }),
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
        referrerPolicy: "no-referrer",
      },
    ),
    value = await responseJson(response);
  if (typeof value !== "object" || value === null)
    throw new Error("Source参照の応答形式が不正です。");
  const row = value as Record<string, unknown>;
  if (
    typeof row.sourceRef !== "string" ||
    !/^source_ref_[a-f0-9]{32}$/.test(row.sourceRef) ||
    typeof row.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(row.expiresAt))
  )
    throw new Error("Source参照の応答形式が不正です。");
  return { sourceRef: row.sourceRef, expiresAt: row.expiresAt };
}

export async function uploadSourceZip(
  fetcher: RenderFetch,
  ticket: BrowserSourceTicket,
  body: Blob,
): Promise<void> {
  if (!ticket.uploadRequired) return;
  if (ticket.uploadUrl === undefined || ticket.uploadTicket === undefined)
    throw new Error("Sourceアップロード情報がありません。");
  const response = await fetcher(ticket.uploadUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ticket.uploadTicket}`,
      "Content-Type": "application/zip",
    },
    body,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw await responseError(response);
}

export async function createAdminSourceRenderTicket(
  fetcher: RenderFetch,
  origin: string,
  apiKeyId: string,
  sourceId: string,
  entrypoint: string,
  idempotencyKey: string,
  csrfToken: string,
  outputs: RenderOutput[] = ["pdf"],
  engine?: RenderEngine,
): Promise<BrowserSourceRenderTicket> {
  const response = await fetcher(
      new URL("/admin/api/v1/jobs/render-tickets", origin),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ apiKeyId, sourceId, entrypoint, outputs, engine }),
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
        referrerPolicy: "no-referrer",
      },
    ),
    value = await responseJson(response);
  if (typeof value !== "object" || value === null)
    throw new Error("Job応答の形式が不正です。");
  const row = value as Record<string, unknown>;
  if (
    typeof row.jobId !== "string" ||
    !JOB_ID_PATTERN.test(row.jobId) ||
    typeof row.jobTicket !== "string" ||
    row.jobTicket.length < 16 ||
    typeof row.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(row.expiresAt))
  )
    throw new Error("Job応答の形式が不正です。");
  return {
    jobId: row.jobId,
    jobTicket: row.jobTicket,
    expiresAt: row.expiresAt,
  };
}

export async function uploadRenderZip(
  fetcher: RenderFetch,
  ticket: BrowserRenderTicket,
  file: File,
): Promise<void> {
  const response = await fetcher(ticket.uploadUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ticket.uploadTicket}`,
      "Content-Type": "application/zip",
    },
    body: file,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw await responseError(response);
}

export async function fetchRenderJob(
  fetcher: RenderFetch,
  origin: string,
  jobId: string,
  jobTicket: string,
): Promise<BrowserJobStatus> {
  const url = new URL(`/api/v1/jobs/${encodeURIComponent(jobId)}`, origin);
  url.searchParams.set(
    "fresh",
    `${Date.now()}-${globalThis.crypto.randomUUID()}`,
  );
  const response = await fetcher(url, {
    headers: {
      Authorization: `Bearer ${jobTicket}`,
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    },
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  return parseJobStatus(await responseJson(response), jobId);
}

export async function cancelRenderJob(
  fetcher: RenderFetch,
  origin: string,
  jobId: string,
  jobTicket: string,
): Promise<void> {
  const response = await fetcher(
    new URL(`/api/v1/jobs/${encodeURIComponent(jobId)}/cancel`, origin),
    {
      method: "POST",
      headers: { Authorization: `Bearer ${jobTicket}` },
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
    },
  );
  if (!response.ok) throw await responseError(response);
}

export async function fetchRenderArtifact(
  fetcher: RenderFetch,
  origin: string,
  jobTicket: string,
  artifact: BrowserJobArtifact,
): Promise<Blob> {
  const url = new URL(artifact.downloadUrl, origin);
  if (url.origin !== new URL(origin).origin)
    throw new Error("成果物の取得先が公開Renderer APIと一致しません。");
  url.searchParams.set(
    "fresh",
    `${Date.now()}-${globalThis.crypto.randomUUID()}`,
  );
  const response = await fetcher(url, {
    headers: {
      Authorization: `Bearer ${jobTicket}`,
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    },
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw await responseError(response);
  const blob = await response.blob();
  if (blob.size !== artifact.size)
    throw new Error("成果物のサイズがサーバー情報と一致しません。");
  const digest = await sha256Hex(new Uint8Array(await blob.arrayBuffer()));
  if (digest !== artifact.sha256)
    throw new Error("成果物のSHA-256がサーバー情報と一致しません。");
  return blob;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export interface RenewableAdminJobTicket {
  jobId: string;
  jobTicket: string;
  expiresAt?: string;
  renewal?: Promise<void>;
}

// Shared by polling, cancellation and both artifact download paths. An expired
// bearer is retried once; concurrent operations share the same renewal.
export async function withAdminJobTicket<T>(
  fetcher: RenderFetch,
  origin: string,
  csrfToken: string,
  access: RenewableAdminJobTicket,
  operation: (ticket: string) => Promise<T>,
): Promise<T> {
  const renew = async () => {
    access.renewal ??= (async () => {
      const request = (csrf: string) =>
        fetcher(
          new URL(
            `/admin/api/v1/jobs/${encodeURIComponent(access.jobId)}/access-ticket`,
            origin,
          ),
          {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
            referrerPolicy: "no-referrer",
            headers: {
              "X-CSRF-Token": csrf,
              "Content-Type": "application/json",
            },
            body: "{}",
          },
        );
      let response = await request(csrfToken);
      if (response.status === 403) {
        const error = await responseError(response);
        if ((error as Error & { code?: string }).code !== "CSRF_TOKEN_REQUIRED")
          throw error;
        const session = (await responseJson(
          await fetcher(new URL("/auth/session", origin), {
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
          }),
        )) as { csrfToken?: unknown };
        if (typeof session.csrfToken !== "string" || !session.csrfToken)
          throw new Error("再ログイン後のセッションを確認できませんでした。");
        response = await request(session.csrfToken);
      }
      const value = (await responseJson(
        response,
      )) as Partial<BrowserSourceRenderTicket>;
      if (
        value.jobId !== access.jobId ||
        typeof value.jobTicket !== "string" ||
        !value.jobTicket ||
        typeof value.expiresAt !== "string" ||
        !Number.isFinite(Date.parse(value.expiresAt)) ||
        Date.parse(value.expiresAt) <= Date.now()
      )
        throw new Error("Jobチケット更新の応答が不正です。");
      access.jobTicket = value.jobTicket;
      access.expiresAt = value.expiresAt;
    })();
    const pending = access.renewal;
    try {
      await pending;
    } finally {
      if (access.renewal === pending) delete access.renewal;
    }
  };
  if (access.expiresAt && Date.parse(access.expiresAt) <= Date.now())
    await renew();
  const used = access.jobTicket;
  try {
    return await operation(used);
  } catch (error) {
    if ((error as { status?: number } | null)?.status !== 401) throw error;
    if (access.jobTicket === used) await renew();
    return operation(access.jobTicket);
  }
}

function jobStatusLabel(status: string): string {
  return (
    (
      {
        reserved: "予約済み",
        uploading: "アップロード中",
        queued: "待機中",
        validating: "検証中",
        running: "変換中",
        succeeded: "変換成功",
        failed: "変換失敗",
        timeout: "タイムアウト",
        canceled: "キャンセル済み",
        rejected: "受付拒否",
        deleting: "削除中",
        deleted: "削除済み",
        expired: "保存期限切れ",
        waiting: "ブラウザ内で待機中",
        preparing: "Source準備中",
        "failed-local": "操作・接続エラー",
        "canceled-local": "キャンセル済み",
        canceling: "中止を確認中",
      } as Record<string, string>
    )[status] ?? status
  );
}

export function installRenderWorkflow(
  csrfToken: string,
  message: (key: AdminRenderMessage) => string,
  upload: UploadMessages,
): void {
  const form = document.querySelector<HTMLFormElement>("#render-preflight"),
    input = document.querySelector<HTMLInputElement>("#project-files"),
    directory = document.querySelector<HTMLInputElement>("#project-directory"),
    inspect = document.querySelector<HTMLButtonElement>("#inspect-files"),
    error = document.querySelector<HTMLElement>("#render-error"),
    status = document.querySelector<HTMLElement>("#render-status"),
    summary = document.querySelector<HTMLElement>("#render-summary"),
    selection = document.querySelector<HTMLElement>("#render-selection"),
    startForm = document.querySelector<HTMLFormElement>("#render-start"),
    renderNow = document.querySelector<HTMLInputElement>("#render-now"),
    engineSelect = document.querySelector<HTMLSelectElement>("#render-engine"),
    engineNotice = document.querySelector<HTMLElement>("#render-engine-notice"),
    svgOutput = document.querySelector<HTMLInputElement>("#render-svg"),
    target = document.querySelector<HTMLSelectElement>("#render-target"),
    start = document.querySelector<HTMLButtonElement>("#start-render"),
    createRef = document.querySelector<HTMLButtonElement>("#create-source-ref"),
    sourceRefOutput =
      document.querySelector<HTMLOutputElement>("#source-ref-output"),
    batchSection = document.querySelector<HTMLElement>("#render-batch"),
    rows = document.querySelector<HTMLElement>("#render-items"),
    batchSummary = document.querySelector<HTMLElement>("#render-batch-summary"),
    downloadSuccessful = document.querySelector<HTMLButtonElement>(
      "#download-successful-render",
    ),
    retryFailed = document.querySelector<HTMLButtonElement>(
      "#retry-failed-render",
    ),
    cancelAll = document.querySelector<HTMLButtonElement>("#cancel-all-render");
  if (
    !form ||
    !input ||
    !directory ||
    !inspect ||
    !error ||
    !status ||
    !summary ||
    !selection ||
    !startForm ||
    !renderNow ||
    !engineSelect ||
    !engineNotice ||
    !svgOutput ||
    !target ||
    !start ||
    !createRef ||
    !sourceRefOutput ||
    !batchSection ||
    !rows ||
    !batchSummary ||
    !downloadSuccessful ||
    !retryFailed ||
    !cancelAll
  )
    return;
  if (!Reflect.has(directory, "webkitdirectory"))
    directory.closest("label")?.setAttribute("hidden", "");

  type Prepared = {
    label: string;
    entrypoint: string;
    blob: Blob;
    size: number;
    sha256: string;
    selected: boolean;
  };
  type Task = Prepared & {
    id: string;
    state: string;
    jobId?: string;
    jobTicket?: string;
    expiresAt?: string;
    renewal?: Promise<void>;
    retryKey?: string;
    job?: BrowserJobStatus;
    message?: string;
    canceled: boolean;
    sourceKey: string;
    sourceId?: string;
  };
  type RenderSettings = { engine: RenderEngine; outputs: RenderOutput[] };
  let prepared: Prepared[] = [],
    tasks: Task[] = [],
    sharedBlob: Blob | undefined,
    generation = 0,
    targetsReady = false,
    running = false,
    issuingReference = false,
    svgSupport: ReadonlyMap<string, boolean> = new Map();
  const fetcher: RenderFetch = (input, init) => {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    headers.set("Accept-Language", document.documentElement.lang || "en");
    headers.set("Prefer", storageDiagnosticsPreference);
    return globalThis.fetch(input, { ...init, headers });
  };
  const origin = globalThis.location.origin,
    renderTargets = fetchAdminRenderTargets(fetcher, origin),
    sleep = (ms: number) =>
      new Promise((resolve) => globalThis.setTimeout(resolve, ms));
  const updateStart = () => {
    const chosen = prepared.filter((item) => item.selected);
    const registerOnly = !renderNow.checked,
      svgUnavailable = svgSupport.get(engineSelect.value) === false;
    start.textContent = message(
      registerOnly ? "registerInputFiles" : "startSelectedDocuments",
    );
    start.disabled =
      running ||
      !targetsReady ||
      target.value === "" ||
      (registerOnly && sharedBlob
        ? prepared.length === 0
        : chosen.length === 0);
    engineSelect.disabled = running || registerOnly;
    svgOutput.disabled = engineSelect.disabled || svgUnavailable;
    engineNotice.hidden = registerOnly || !svgUnavailable;
    createRef.disabled =
      running ||
      issuingReference ||
      !targetsReady ||
      target.value === "" ||
      chosen.length === 0 ||
      (sharedBlob === undefined && chosen.length !== 1);
  };
  const setRunning = (value: boolean) => {
    running = value;
    input.disabled = value;
    directory.disabled = value;
    target.disabled = value || !targetsReady;
    renderNow.disabled = value;
    inspect.disabled =
      value ||
      (input.files?.length ?? 0) + (directory.files?.length ?? 0) === 0;
    updateStart();
  };
  const withTicket = <T>(
    task: Task,
    operation: (ticket: string, jobId: string) => Promise<T>,
  ) => {
    const jobId = task.jobId;
    if (!jobId || !task.jobTicket) throw new Error("Jobチケットがありません。");
    return withAdminJobTicket(
      fetcher,
      origin,
      csrfToken,
      task as Task & RenewableAdminJobTicket,
      (ticket) => operation(ticket, jobId),
    );
  };
  const clearTickets = () => {
    for (const task of tasks)
      if (task.jobTicket !== undefined) task.jobTicket = "";
  };
  const reset = () => {
    if (running) return;
    generation += 1;
    clearTickets();
    prepared = [];
    tasks = [];
    sharedBlob = undefined;
    running = false;
    summary.hidden = true;
    batchSection.hidden = true;
    selection.replaceChildren();
    rows.replaceChildren();
    error.textContent = "";
    status.textContent = "";
    sourceRefOutput.textContent = "";
    batchSummary.replaceChildren();
    downloadSuccessful.disabled = true;
    retryFailed.disabled = true;
    inspect.disabled =
      (input.files?.length ?? 0) + (directory.files?.length ?? 0) === 0;
    input.disabled = false;
    directory.disabled = false;
    target.disabled = !targetsReady;
    updateStart();
  };
  const addChoice = (item: Prepared) => {
    const label = document.createElement("label"),
      box = document.createElement("input"),
      text = document.createElement("span");
    box.type = "checkbox";
    box.checked = item.selected;
    box.addEventListener("change", () => {
      item.selected = box.checked;
      updateStart();
    });
    text.textContent = `${item.label}（${formatBytes(item.size)}）`;
    label.append(box, text);
    selection.append(label);
  };
  const inspectSelected = async () => {
    if (running) return;
    const files = [...(input.files ?? []), ...(directory.files ?? [])],
      current = ++generation;
    prepared = [];
    sharedBlob = undefined;
    selection.replaceChildren();
    summary.hidden = true;
    error.textContent = "";
    status.textContent = message("loading");
    inspect.disabled = true;
    updateStart();
    // Build an isolated selection; publish it only if it is still current.
    const commitSelection = (items: Prepared[], blob: Blob | undefined) => {
      prepared = items;
      sharedBlob = blob;
    };
    try {
      const { sourceLimits } = await renderTargets;
      if (current !== generation) return;
      let prepared: Prepared[] = [],
        sharedBlob: Blob | undefined,
        sharedSize = 0;
      const details = document.createElement("div");
      if (files.length === 0) throw new Error("ファイルを選択してください。");
      const zips = files.filter((file) =>
          file.name.toLowerCase().endsWith(".zip"),
        ),
        tex = files.filter((file) => file.name.toLowerCase().endsWith(".tex"));
      if (zips.length > 0 && files.length > 1)
        throw UploadDiagnostic.create("mixedZipSelection");
      if (zips.length === 1) {
        const file = zips[0] as File;
        if (file.size === 0) throw UploadDiagnostic.create("zipInvalid");
        if (file.size > sourceLimits.maxUploadBytes)
          throw UploadDiagnostic.create("zipSize", { limit: sourceLimits.maxUploadBytes });
        const bytes = new Uint8Array(await file.arrayBuffer()),
          found = inspectZipCandidates(bytes, sourceLimits),
          sha = await sha256Hex(bytes);
        sharedBlob = new Blob([bytes], {
          type: "application/zip",
        });
        sharedSize = bytes.length;
        prepared = found.texFiles.map((entrypoint) => ({
          label: entrypoint === "main.tex" ? file.name : entrypoint,
          entrypoint,
          blob: sharedBlob as Blob,
          size: sharedSize,
          sha256: sha,
          selected:
            entrypoint === "main.tex" ||
            (!found.hasMainTex && found.texFiles.length <= 20),
        }));
      } else if (
        tex.length === files.length &&
        files.every((file) => !file.webkitRelativePath)
      ) {
        if (files.length > 200)
          throw new Error("一度に変換できる文書は200件までです。");
        for (const file of tex) {
          if (file.size <= 0) throw new Error(`${file.name} は空です。`);
          const archiveTooLarge = () =>
            new Error(
              `${file.name} のZIP化後の送信上限は${sourceLimits.maxUploadBytes} Bです。`,
            );
          if (file.size > sourceLimits.maxUploadBytes) throw archiveTooLarge();
          const archive = zipSingleTex(
            new Uint8Array(await file.arrayBuffer()),
            {
              maxBytes: sourceLimits.maxUploadBytes,
              error: archiveTooLarge,
            },
          );
          const blob = new Blob([archive], {
            type: "application/zip",
          });
          prepared.push({
            label: file.name,
            entrypoint: "main.tex",
            blob,
            size: archive.length,
            sha256: await sha256Hex(archive),
            selected: true,
          });
        }
      } else {
        const maxFiles = Math.min(
          sourceLimits.maxFileCount,
          sourceLimits.maxZipEntries,
          65_534,
        );
        if (files.length > maxFiles)
          throw UploadDiagnostic.create("fileCount", { limit: maxFiles });
        const firstSegments = files.map(
            (file) => file.webkitRelativePath.split("/")[0],
          ),
          stripRoot =
            firstSegments[0] !== "" &&
            firstSegments.every((segment) => segment === firstSegments[0]);
        const entries = files.map((file) => {
          const original = file.webkitRelativePath || file.name,
            name = stripRoot
              ? original.split("/").slice(1).join("/")
              : original;
          if (
            !name ||
            name.startsWith("/") ||
            name.includes("\\") ||
            name
              .split("/")
              .some(
                (segment) => !segment || segment === "." || segment === "..",
              )
          )
            throw new Error(`${file.name} のパスは利用できません。`);
          return { name, size: file.size, file };
        });
        if (entries.some(({ size }) => size > sourceLimits.maxUploadBytes))
          throw UploadDiagnostic.create("zipMemberSize", { limit: sourceLimits.maxUploadBytes });
        if (
          entries.reduce((total, { size }) => total + size, 0) >
          sourceLimits.maxExtractedBytes
        )
          throw UploadDiagnostic.create("zipExpandedSize", { limit: sourceLimits.maxExtractedBytes });
        const archive = await zipSelectedFiles(
          entries,
          maxFiles,
          {
            maxBytes: sourceLimits.maxUploadBytes,
            error: () => UploadDiagnostic.create("zipSize", { limit: sourceLimits.maxUploadBytes }),
          },
          () => current === generation,
        );
        if (archive === undefined || current !== generation) return;
        const entrypoints = entries
          .map((file) => file.name)
          .filter((name) => name.toLowerCase().endsWith(".tex"));
        if (entrypoints.length === 0)
          throw UploadDiagnostic.create("noTex");
        sharedBlob = new Blob([archive], {
          type: "application/zip",
        });
        sharedSize = archive.length;
        const sha = await sha256Hex(archive),
          fileList = document.createElement("details"),
          fileSummary = document.createElement("summary"),
          list = document.createElement("ul");
        fileSummary.textContent = `送信ファイル ${entries.length}件`;
        list.className = "source-tree";
        for (const file of entries) {
          const item = document.createElement("li"),
            code = document.createElement("code");
          code.textContent = file.name;
          item.append(code);
          list.append(item);
        }
        fileList.append(fileSummary, list);
        details.append(fileList);
        prepared = entrypoints.map((entrypoint) => ({
          label: entrypoint,
          entrypoint,
          blob: sharedBlob as Blob,
          size: sharedSize,
          sha256: sha,
          selected: entrypoint === "main.tex" || entrypoints.length === 1,
        }));
      }
      if (current !== generation) return;
      commitSelection(prepared, sharedBlob);
      selection.append(details);
      prepared.forEach(addChoice);
      summary.hidden = false;
      status.textContent = upload.text("candidatesReady", { count: prepared.length });
      document.dispatchEvent(
        new CustomEvent("latex-renderer:preflight-ready", {
          detail: { count: prepared.length },
        }),
      );
    } catch (caught) {
      if (current === generation) {
        status.textContent = "";
        error.textContent = upload.error(caught);
      }
    } finally {
      if (current === generation) {
        inspect.disabled = false;
        updateStart();
      }
    }
  };
  const retryable = (caught: unknown) => {
    const value = caught as { code?: unknown; status?: unknown };
    return (
      value.code === "QUEUE_FULL" ||
      value.code === "ACCOUNT_QUEUE_LIMIT" ||
      (typeof value.status === "number" && value.status >= 500)
    );
  };
  const bounded = async <T>(operation: () => Promise<T>): Promise<T> => {
    let last: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await operation();
      } catch (caught) {
        last = caught;
        if (!retryable(caught) || attempt === 3) throw caught;
        const { retryAfterMs = 0 } = caught as { retryAfterMs?: number };
        await sleep(Math.max(retryAfterMs, 300 * 2 ** attempt));
      }
    }
    throw last;
  };
  const taskFinished = (state: string) =>
    TERMINAL_JOB_STATUSES.has(state) ||
    state === "registered" ||
    state === "canceled-local";
  const renderRows = () => {
    rows.replaceChildren();
    for (const task of tasks) {
      const row = document.createElement("tr"),
        name = document.createElement("td"),
        state = document.createElement("td"),
        job = document.createElement("td"),
        actions = document.createElement("td");
      name.dataset.label = message("document");
      state.dataset.label = message("status");
      job.dataset.label = message("jobId2");
      actions.dataset.label = message("actions");
      actions.className = "actions-cell";
      name.textContent = task.job?.engine
        ? `${task.label} · ${task.job.engine}`
        : task.label;
      state.textContent =
        task.message ??
        (task.state === "registered"
          ? message("sourceRegistered")
          : jobStatusLabel(task.state));
      if (task.job?.stages && task.state !== "failed-local") {
        const { pdf, svg } = task.job.stages,
          partial =
            pdf.status === "succeeded" &&
            ["failed", "timeout", "canceled"].includes(svg.status);
        state.textContent =
          (partial ? "部分成功 — " : "") +
          `PDF: ${jobStatusLabel(pdf.status)} / SVG: ${jobStatusLabel(svg.status)}`;
      }
      if (task.job)
        state.textContent += resourceWaitLabel(
          task.job,
          message,
          document.documentElement.lang || "en",
        );
      job.textContent = task.jobId ?? "—";
      if (task.sourceId) {
        const source = document.createElement("a");
        source.href = `/admin/sources/?source=${encodeURIComponent(task.sourceId)}`;
        source.textContent = task.sourceId;
        source.className = "button secondary";
        actions.append(source);
      }
      if (!taskFinished(task.state) && task.state !== "failed-local") {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "secondary";
        button.textContent = "中止";
        button.addEventListener("click", () => void cancelTask(task));
        actions.append(button);
      }
      if (task.job && task.jobTicket) {
        for (const [path, label] of [
          ["result.pdf", "PDF"],
          ["compile.log", "ログ"],
          ["errors.json", "エラー"],
          ["svg/compile.log", "SVGログ"],
          ["svg/errors.json", "SVGエラー"],
        ] as const) {
          const artifact = task.job.artifacts.find(
            (item) => item.relativePath === path,
          );
          if (artifact) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "secondary";
            button.textContent = label;
            button.addEventListener(
              "click",
              () => void download(task, artifact, path),
            );
            actions.append(button);
          }
        }
        const svgArtifacts = task.job.artifacts.filter(
          (artifact) =>
            artifact.type === "svg" || artifact.type === "svg_manifest",
        );
        if (svgArtifacts.length > 0) {
          const details = document.createElement("details"),
            summary = document.createElement("summary"),
            list = document.createElement("div");
          summary.textContent = `SVG (${svgArtifacts.length})`;
          list.className = "actions";
          for (const artifact of svgArtifacts) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "secondary";
            button.textContent =
              artifact.type === "svg_manifest"
                ? "manifest.json"
                : (artifact.relativePath.split("/").at(-1) ?? "SVG");
            button.addEventListener(
              "click",
              () => void download(task, artifact, artifact.relativePath),
            );
            list.append(button);
          }
          details.append(summary, list);
          actions.append(details);
        }
        const preview = task.job.previews[0];
        if (preview) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "secondary";
          button.textContent = "プレビュー";
          button.addEventListener(
            "click",
            () => void download(task, preview, "page-1.png"),
          );
          actions.append(button);
        }
      }
      if (task.jobId) {
        if (task.state === "failed-local" && task.jobTicket) {
          const resume = document.createElement("button");
          resume.type = "button";
          resume.className = "secondary";
          resume.textContent = "監視を再開";
          resume.disabled = running;
          resume.addEventListener("click", () => void resumeMonitoring(task));
          actions.append(resume);
        }
        const detail = document.createElement("a");
        detail.className = "button secondary";
        detail.href = `/admin/jobs/?job=${encodeURIComponent(task.jobId)}`;
        detail.textContent = message("result");
        actions.append(detail);
      }
      row.append(name, state, job, actions);
      rows.append(row);
    }
    const succeeded = tasks.filter(
        (task) => task.state === "succeeded" || task.state === "registered",
      ).length,
      completed = tasks.filter(
        (task) => taskFinished(task.state) || task.state === "failed-local",
      ).length,
      failed = completed - succeeded,
      active = tasks.length - completed;
    batchSummary.replaceChildren();
    for (const [label, value] of [
      [message("succeeded"), succeeded],
      [message("failed"), failed],
      [message("processing"), active],
    ] as const) {
      const item = document.createElement("div"),
        title = document.createElement("strong"),
        count = document.createElement("p");
      title.textContent = label;
      count.textContent = String(value);
      item.append(title, count);
      batchSummary.append(item);
    }
    downloadSuccessful.disabled = !tasks.some(
      (task) =>
        task.state === "succeeded" &&
        task.jobTicket &&
        task.job?.artifacts.some((item) => item.relativePath === "result.pdf"),
    );
    retryFailed.disabled =
      running ||
      !tasks.some(
        (task) =>
          task.jobId &&
          ["failed", "timeout", "canceled", "rejected"].includes(task.state),
      );
    if (running) {
      status.textContent = `${tasks.length}件中 ${completed}件完了（最大3件ずつ処理）`;
    }
  };
  const cancelTask = async (task: Task) => {
    task.canceled = true;
    if (task.jobId && task.jobTicket) {
      task.message = "中止を要求中";
      renderRows();
      try {
        await withTicket(task, (ticket, jobId) =>
          cancelRenderJob(fetcher, origin, jobId, ticket),
        );
        if (!TERMINAL_JOB_STATUSES.has(task.state)) task.state = "canceling";
      } catch (caught) {
        task.state = "failed-local";
        task.message = `中止を確認できませんでした: ${caught instanceof Error ? caught.message : String(caught)}`;
      }
    } else {
      task.state = "canceled-local";
      task.message = "開始前に中止";
    }
    renderRows();
  };
  const download = async (
    task: Task,
    artifact: BrowserJobArtifact,
    name: string,
  ) => {
    if (!task.jobTicket) return;
    try {
      const blob = await withTicket(task, (ticket) =>
          fetchRenderArtifact(fetcher, origin, ticket, artifact),
        ),
        url = URL.createObjectURL(blob),
        anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${task.label}-${name.split("/").at(-1) ?? "artifact"}`;
      anchor.rel = "noopener";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      globalThis.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (caught) {
      error.textContent =
        caught instanceof Error ? caught.message : String(caught);
    }
  };
  const reserveSource = async (task: Task, apiKeyId: string) => {
    const key = `source-${task.sourceKey}`,
      ticket = await bounded(() =>
        createAdminSourceTicket(
          fetcher,
          origin,
          apiKeyId,
          task.size,
          task.sha256,
          key,
          csrfToken,
        ),
      );
    if (ticket.uploadRequired) {
      task.state = "uploading";
      renderRows();
      await bounded(() => uploadSourceZip(fetcher, ticket, task.blob));
      if (ticket.uploadTicket) ticket.uploadTicket = "";
    }
    task.sourceId = ticket.sourceId;
    return ticket.sourceId;
  };
  const sourceReservations = new Set<Promise<void>>();
  const reserveBatchSource = async (task: Task, apiKeyId: string) => {
    while (sourceReservations.size >= 2) await Promise.race(sourceReservations);
    if (task.canceled) return;
    const reservation = reserveSource(task, apiKeyId);
    const settled = reservation.then(
      () => {},
      () => {},
    );
    sourceReservations.add(settled);
    try {
      return await reservation;
    } finally {
      sourceReservations.delete(settled);
    }
  };
  const poll = async (task: Task, current: number) => {
    let failures = 0;
    while (current === generation && task.jobId && task.jobTicket) {
      try {
        const job = await withTicket(task, (ticket, jobId) =>
          fetchRenderJob(fetcher, origin, jobId, ticket),
        );
        failures = 0;
        task.state =
          task.canceled && !TERMINAL_JOB_STATUSES.has(job.status)
            ? "canceling"
            : job.status;
        task.job = job;
        delete task.message;
        renderRows();
        if (TERMINAL_JOB_STATUSES.has(job.status)) return;
      } catch (caught) {
        failures += 1;
        if (failures >= 3) throw caught;
      }
      await sleep(1500);
    }
  };
  const resumeMonitoring = async (task: Task) => {
    if (running) return;
    setRunning(true);
    delete task.message;
    task.state = task.canceled ? "canceling" : "waiting";
    renderRows();
    try {
      if (task.canceled) await cancelTask(task);
      await poll(task, generation);
    } catch (caught) {
      task.state = "failed-local";
      task.message = caught instanceof Error ? caught.message : String(caught);
    } finally {
      setRunning(false);
      renderRows();
      status.textContent = TERMINAL_JOB_STATUSES.has(task.state)
        ? "Jobの終了状態を確認しました。"
        : "Jobの状態を確認できませんでした。ログイン状態と結果詳細を確認してください。";
    }
  };
  const runTask = async (
    task: Task,
    apiKeyId: string,
    current: number,
    render: RenderSettings | undefined,
  ) => {
    // Cancellation can be changed by another event handler while awaiting a
    // reservation. Read through a function instead of narrowing it once.
    const isCanceled = () => task.canceled;
    if (isCanceled()) return;
    try {
      task.state = "preparing";
      renderRows();
      const sourceId =
        task.sourceId ?? (await reserveBatchSource(task, apiKeyId));
      if (sourceId === undefined || isCanceled()) {
        renderRows();
        return;
      }
      if (render === undefined) {
        task.state = "registered";
        renderRows();
        return;
      }
      const ticket = await bounded(() =>
        createAdminSourceRenderTicket(
          fetcher,
          origin,
          apiKeyId,
          sourceId,
          task.entrypoint,
          `job-${task.id}`,
          csrfToken,
          render.outputs,
          render.engine === "lualatex" ? undefined : render.engine,
        ),
      );
      task.jobId = ticket.jobId;
      task.jobTicket = ticket.jobTicket;
      task.expiresAt = ticket.expiresAt;
      if (isCanceled()) {
        await cancelTask(task);
        if (task.state !== "failed-local") await poll(task, current);
        return;
      }
      task.state = "queued";
      renderRows();
      await poll(task, current);
    } catch (caught) {
      task.state = "failed-local";
      task.message = caught instanceof Error ? caught.message : String(caught);
      renderRows();
    }
  };
  const runBatch = async (
    apiKeyId: string,
    current: number,
    render: RenderSettings | undefined,
  ) => {
    const selected = tasks;
    try {
      if (sharedBlob && selected.length > 1) {
        const shared = selected[0] as Task;
        try {
          const sourceId = await reserveSource(shared, apiKeyId);
          for (const item of selected) item.sourceId = sourceId;
        } catch (caught) {
          for (const item of selected) {
            item.state = "failed-local";
            item.message =
              caught instanceof Error ? caught.message : String(caught);
          }
          renderRows();
          return;
        }
      }
      await runBoundedBatch(selected, 3, async (task) => {
        if (!task.canceled) await runTask(task, apiKeyId, current, render);
      });
      status.textContent =
        current === generation &&
        selected.every((task) => taskFinished(task.state))
          ? selected.every((task) => task.state === "registered")
            ? message("sourceRegistered")
            : "すべての処理が終了しました。"
          : "一部の処理結果を確認できませんでした。結果詳細で状態を確認してください。";
    } finally {
      setRunning(false);
      renderRows();
    }
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void inspectSelected();
  });
  input.addEventListener("change", () => {
    if ((input.files?.length ?? 0) > 0) directory.value = "";
    reset();
  });
  directory.addEventListener("change", () => {
    if ((directory.files?.length ?? 0) > 0) input.value = "";
    reset();
  });
  target.addEventListener("change", updateStart);
  renderNow.addEventListener("change", updateStart);
  engineSelect.addEventListener("change", updateStart);
  createRef.addEventListener("click", () => {
    const apiKeyId = target.value;
    if (createRef.disabled || apiKeyId === "") return;
    const chosen = prepared.filter((item) => item.selected),
      source = chosen[0];
    if (source === undefined) return;
    issuingReference = true;
    updateStart();
    sourceRefOutput.textContent = "Sourceを準備しています…";
    error.textContent = "";
    void (async () => {
      try {
        const ticket = await createAdminSourceTicket(
          fetcher,
          origin,
          apiKeyId,
          source.size,
          source.sha256,
          `remote-mcp-source-${globalThis.crypto.randomUUID()}`,
          csrfToken,
        );
        if (ticket.uploadRequired)
          await uploadSourceZip(fetcher, ticket, source.blob);
        const reference = await createAdminSourceRef(
          fetcher,
          origin,
          apiKeyId,
          ticket.sourceId,
          csrfToken,
        );
        sourceRefOutput.textContent = `${reference.sourceRef}（有効期限: ${new Date(reference.expiresAt).toLocaleString()}）`;
      } catch (caught) {
        sourceRefOutput.textContent = "";
        error.textContent =
          caught instanceof Error ? caught.message : String(caught);
      } finally {
        issuingReference = false;
        updateStart();
      }
    })();
  });
  startForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const apiKeyId = target.value;
    if (running || !targetsReady || apiKeyId === "") return;
    const shouldRender = renderNow.checked;
    const chosen =
      !shouldRender && sharedBlob
        ? prepared.slice(0, 1)
        : prepared.filter((item) => item.selected);
    if (chosen.length === 0) return;
    const render: RenderSettings | undefined = shouldRender
      ? {
          engine: engineSelect.value as RenderEngine,
          outputs:
            svgOutput.checked && !svgOutput.disabled ? ["pdf", "svg"] : ["pdf"],
        }
      : undefined;
    const current = ++generation;
    tasks = chosen.map((item, index) => ({
      ...item,
      id: `${current}-${index}-${globalThis.crypto.randomUUID()}`,
      state: "waiting",
      canceled: false,
      sourceKey: `${current}-${index}-${globalThis.crypto.randomUUID()}`,
    }));
    setRunning(true);
    summary.hidden = true;
    batchSection.hidden = false;
    error.textContent = "";
    status.textContent = `${tasks.length}件を最大3件ずつ処理します。`;
    renderRows();
    updateStart();
    void runBatch(apiKeyId, current, render);
  });
  cancelAll.addEventListener("click", () => {
    for (const task of tasks)
      if (!taskFinished(task.state) && task.state !== "failed-local")
        void cancelTask(task);
  });
  downloadSuccessful.addEventListener("click", () => {
    downloadSuccessful.disabled = true;
    error.textContent = "";
    void (async () => {
      try {
        const files: { name: string; bytes: Uint8Array }[] = [];
        for (const [index, task] of tasks.entries()) {
          const artifact = task.job?.artifacts.find(
            (item) => item.relativePath === "result.pdf",
          );
          if (task.state !== "succeeded" || !task.jobTicket || !artifact)
            continue;
          const blob = await withTicket(task, (ticket) =>
            fetchRenderArtifact(fetcher, origin, ticket, artifact),
          );
          files.push({
            name: `${String(index + 1).padStart(2, "0")}-${task.label.replace(/[^A-Za-z0-9._-]+/g, "_")}.pdf`,
            bytes: new Uint8Array(await blob.arrayBuffer()),
          });
        }
        const archive = zipStoredFiles(files),
          url = URL.createObjectURL(
            new Blob([archive.slice().buffer], { type: "application/zip" }),
          ),
          anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "latex-renderer-pdfs.zip";
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        globalThis.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } catch (caught) {
        error.textContent = upload.error(caught);
      } finally {
        renderRows();
      }
    })();
  });
  retryFailed.addEventListener("click", () => {
    if (running) return;
    setRunning(true);
    retryFailed.disabled = true;
    error.textContent = "";
    void (async () => {
      const created: Task[] = [];
      try {
        for (const task of tasks) {
          if (
            !task.jobId ||
            !["failed", "timeout", "canceled", "rejected"].includes(task.state)
          )
            continue;
          const response = await fetcher(
            `${origin}/admin/api/v1/jobs/${encodeURIComponent(task.jobId)}/retry`,
            {
              method: "POST",
              credentials: "same-origin",
              cache: "no-store",
              headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
                "X-CSRF-Token": csrfToken,
                "Idempotency-Key": (task.retryKey ??=
                  globalThis.crypto.randomUUID()),
              },
              body: "{}",
            },
          );
          const value = (await responseJson(
            response,
          )) as Partial<JobRetryResponse>;
          if (
            typeof value.id !== "string" ||
            !JOB_ID_PATTERN.test(value.id) ||
            value.retryOfJobId !== task.jobId
          )
            throw new Error("再実行Jobの応答が不正です。");
          task.jobId = value.id;
          task.state = "queued";
          task.canceled = false;
          delete task.job;
          delete task.retryKey;
          task.expiresAt = new Date(0).toISOString();
          task.message = `再実行: ${value.id}`;
          created.push(task);
        }
        status.textContent = `${created.length}件の再実行Jobを作成しました。`;
        renderRows();
      } catch (caught) {
        error.textContent =
          caught instanceof Error ? caught.message : String(caught);
        renderRows();
      } finally {
        // Even when a later reservation fails, monitor Jobs already created.
        await runBoundedBatch(created, 3, async (task) => {
          try {
            await poll(task, generation);
          } catch (caught) {
            task.state = "failed-local";
            task.message =
              caught instanceof Error ? caught.message : String(caught);
          }
        });
        setRunning(false);
        renderRows();
      }
    })();
  });
  globalThis.addEventListener("pagehide", () => {
    generation += 1;
    clearTickets();
    input.value = "";
    directory.value = "";
  });
  reset();
  void fetchRenderCapabilities(fetcher)
    .then((capabilities) => {
      svgSupport = populateRenderEngines(engineSelect, capabilities);
      updateStart();
    })
    .catch(() => {
      // The default LuaLaTeX path remains available without Runtime discovery.
    });
  void renderTargets
    .then(({ items }) => {
      target.replaceChildren();
      const placeholder = new Option(
        message(items.length ? "selectSourceOwnerKey" : "noSourceOwnerKeys"),
        "",
      );
      placeholder.disabled = true;
      target.append(placeholder);
      for (const item of items)
        target.append(
          new Option(
            `${item.userLabel} / ${item.serviceAccountName} / ${item.apiKeyName} (${item.apiKeyId})`,
            item.apiKeyId,
          ),
        );
      target.value = "";
      targetsReady = items.length > 0;
      target.disabled = !targetsReady;
      updateStart();
    })
    .catch((caught: unknown) => {
      target.replaceChildren(new Option("実行先を読み込めませんでした", ""));
      error.textContent =
        caught instanceof Error ? caught.message : String(caught);
    });
}
