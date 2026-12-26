import { readFileSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { basename, join } from "node:path";
import type { Readable } from "node:stream";
import { AppError } from "@latex-renderer/shared";
import type { WorkerJobRow } from "@latex-renderer/database";
import type { WorkerConfig } from "./config.js";
import {
  rendererOutputBlockSize,
  rendererOutputPool,
  verifyRendererOutputQuota,
  type OutputEffectiveness,
} from "../../../deploy/scripts/renderer-output-settings.mjs";
import {
  PROJECT_LIMITS_DELAYED,
  verifyBtrfsOutputProfile,
  verifyScopedRendererStorage,
  type ScopedEffectiveness,
} from "../../../deploy/scripts/scoped-renderer-storage.mjs";

const outputPath = "/work/output";
const exporter = readFileSync(
  new URL("../../../deploy/scripts/renderer-output.pl", import.meta.url),
  "utf8",
);
const headerBytes = 13;
const mountFailureType = 3;
export const rendererOutputMountFailure = String.fromCharCode(
  mountFailureType,
).padEnd(headerBytes, "\0");
const mountFailureHeader = Buffer.from(rendererOutputMountFailure);
export class RendererOutputMountError extends Error {}

// Only the wrapper writes the mount check response to the output stream.
// The renderer command itself writes to stderr.
const failMount = `
  fail_mount() {
    printf '\\00${mountFailureType}${"\\000".repeat(headerBytes - 1)}'
    printf '%s\\n' 'Renderer output limits unavailable' >&2
    exit 125
  }
`;

// Check the mounted capacity before starting either a compiler or a converter.
// Linux rounds the byte limit up to a whole page; the host also limits the
// exact number of file bytes it accepts from the stream.
const checkMount = `
  limits=$(stat -f -c '%t %S %b %c' /work/output) || exit 125
  check_mount() {
    [ "$#" -eq 4 ] && [ "$1" = "$magic" ] && [ "$2" -gt 0 ] &&
      [ "$3" -gt 0 ] && [ "$3" -eq "$(( (bytes - 1) / $2 + 1 ))" ] &&
      [ "$4" -eq "$inodes" ]
  }
  check_mount $limits && [ -w /work/output ] && [ -x /work/output ] || fail_mount
`;

export const rendererOutputProbeWrite = `(set -C; : > .latex-renderer-probe) &&
  /usr/bin/perl -e 'unlink $ARGV[0] or die "Cannot remove renderer output probe: $!"' -- .latex-renderer-probe`;

const probeWrite = `
  if [ "$mode" = reset ]; then
    (cd /work/output && ${rendererOutputProbeWrite}) || fail_mount
  fi
`;

const render = `
  bytes=$1 inodes=$2 exporter=$3 mode=$4 magic=$5
  shift 5
  ${failMount}
  ${checkMount}
  ${probeWrite}
  "$@" >&2
  status=$?
  /usr/bin/perl -e "$exporter" /work/output "$mode" || exit 80
  exit "$status"
`;

const renderScoped = `
  exporter=$1 mode=$2 magic=$3
  shift 3
  ${failMount}
  filesystem=$(stat -f -c '%t' /work/output) || exit 125
  [ "$filesystem" = "$magic" ] && [ -w /work/output ] &&
    [ -x /work/output ] || fail_mount
  ${probeWrite}
  "$@" >&2
  status=$?
  /usr/bin/perl -e "$exporter" /work/output "$mode" || exit 80
  exit "$status"
`;

// The tmpfs holds its root, the files and directories the build may create,
// and the Source directories the renderer mirrors before the build. The mount
// is private to one stage, so its inode limit follows this Job's Source.
function tmpfsOutputInodes(config: WorkerConfig): number {
  return (
    config.maxOutputFileCount +
    config.maxOutputDirectoryCount +
    1 +
    (config.outputSourceDirectories?.size ?? 0)
  );
}

export function rendererOutputMount(config: WorkerConfig): string {
  const { maxOutputBytes, maxOutputFileCount, maxOutputDirectoryCount } =
    config;
  const inodes = tmpfsOutputInodes(config);
  if (
    !Number.isSafeInteger(maxOutputBytes) ||
    maxOutputBytes < 1 ||
    !Number.isSafeInteger(maxOutputFileCount) ||
    maxOutputFileCount < 1 ||
    !Number.isSafeInteger(maxOutputDirectoryCount) ||
    maxOutputDirectoryCount < 1 ||
    !Number.isSafeInteger(inodes)
  )
    throw new Error("Invalid renderer output limits");
  return `${outputPath}:rw,noexec,nosuid,nodev,mode=0700,uid=${config.containerUid},gid=${config.containerGid},size=${maxOutputBytes},nr_inodes=${inodes}`;
}

export function rendererStageOutputConfig(config: WorkerConfig): WorkerConfig {
  if (
    !config.outputDisk ||
    Math.ceil(config.maxOutputBytes / rendererOutputBlockSize) >=
      config.outputDisk.blocks
  )
    return config;
  // Docker prepares a private hard-capped mount for the smaller stage. Its
  // memory allowance is included in the container limit.
  const stage: WorkerConfig = { ...config, outputTmpfs: true };
  delete stage.outputDisk;
  return stage;
}

export function rendererOutputCommand(
  config: WorkerConfig,
  command: string[],
  reset = false,
) {
  const { outputDisk } = config;
  if (outputDisk?.scoped)
    return [
      "-c",
      renderScoped,
      "renderer",
      exporter,
      reset ? "reset" : "disk",
      outputDisk.scoped.magic,
      ...command,
    ];
  return [
    "-c",
    render,
    "renderer",
    String(
      outputDisk === undefined
        ? config.maxOutputBytes
        : outputDisk.blocks * rendererOutputBlockSize,
    ),
    String(outputDisk?.inodes ?? tmpfsOutputInodes(config)),
    exporter,
    reset ? "reset" : outputDisk === undefined ? "tmpfs" : "disk",
    outputDisk === undefined
      ? "1021994"
      : outputDisk.filesystem === "xfs"
        ? "58465342"
        : "ef53",
    ...command,
  ];
}

export function assertRendererOutputDisk(
  outputDisk: NonNullable<WorkerConfig["outputDisk"]>,
  limits: Pick<
    WorkerConfig,
    "maxOutputBytes" | "maxOutputFileCount" | "seccompProfile"
  >,
): OutputEffectiveness & Partial<ScopedEffectiveness & { filesystem: string }> {
  if (outputDisk.scoped) {
    verifyBtrfsOutputProfile(outputDisk.scoped, limits.seccompProfile);
    return verifyScopedRendererStorage(
      outputDisk.scoped,
      limits.maxOutputBytes,
      limits.maxOutputFileCount,
    );
  }
  const pool = outputDisk.pool ?? rendererOutputPool;
  const { byteLimitEffective, fileCountLimitEffective } =
    verifyRendererOutputQuota(pool, outputDisk);
  if (!byteLimitEffective || !fileCountLimitEffective)
    throw new Error(
      "Renderer output volume is not mounted with the configured hard quotas",
    );
  return {
    filesystem: outputDisk.filesystem ?? "ext4",
    byteLimitEffective,
    fileCountLimitEffective,
  };
}

/** The kernel keeps enforcing limits that were verified before. A slow read on
 * a busy host does not mean that they are lost, but the last successful read
 * may not be older than this. */
export const outputLimitDelayMs = 30_000;

/** Like assertRendererOutputDisk, but undefined when a busy host delayed the read. */
export function readOutputLimits(
  ...args: Parameters<typeof assertRendererOutputDisk>
) {
  try {
    const current = assertRendererOutputDisk(...args);
    return current.limitsDelayed ? undefined : current;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === PROJECT_LIMITS_DELAYED)
      return undefined;
    throw error;
  }
}

/** The entries a PDF stage always leaves beneath its output root besides the
 * mirrored Source directories. renderer/compile.sh creates the previews
 * directory, the first preview page (or the input check receipt in its
 * place), the preview description and compile.log. It runs latexmk with the
 * recorder and SyncTeX enabled, so the engine writes its log, auxiliary and
 * recorder files, latexmk its database, and the stage keeps the PDF and its
 * SyncTeX map (under the entrypoint's name unless SVG is requested). An
 * engine that reaches the PDF through an intermediate file leaves that file
 * too: XDV for xelatex, DVI for uplatex and platex. */
export function rendererStageOutputEntries(
  entrypoint: string,
  engine: WorkerJobRow["engine"],
): string[] {
  const name = basename(entrypoint).replace(/\.[^.]*$/, "");
  const intermediate =
    engine === "xelatex"
      ? ["xdv"]
      : engine === "uplatex" || engine === "platex"
        ? ["dvi"]
        : [];
  return [
    "previews",
    "previews/page-1.png",
    ".preview-info.json",
    "compile.log",
    "result.pdf",
    "result.synctex.gz",
    ...["log", "aux", "fls", "fdb_latexmk", ...intermediate].map(
      (extension) => `${name}.${extension}`,
    ),
  ];
}

/** The inode limit of an ext4 volume or project quota is set when the host is
 * prepared, so it cannot follow a Job's Source. Besides the pool root and the
 * stage directory it holds the entries of one stage. Reject a Job before a
 * stage starts when its mirrored Source directories would not leave room for
 * the entries every PDF stage creates. */
export function assertSourceDirectoriesFitOutput(
  config: WorkerConfig,
  entrypoint: string,
  engine: WorkerJobRow["engine"],
): void {
  const { outputDisk, outputSourceDirectories } = config;
  // Scoped storage is limited by its shared allocation, not by this count.
  if (config.outputMonitored || outputDisk === undefined || outputDisk.scoped)
    return;
  const mirrored = outputSourceDirectories?.size ?? 0;
  // Limits too small for any stage are not a property of the Source.
  if (
    mirrored > 0 &&
    mirrored + rendererStageOutputEntries(entrypoint, engine).length >
      outputDisk.inodes - 2
  )
    throw new AppError(
      "SOURCE_DIRECTORY_LIMIT",
      "Source has too many directories for the renderer output limits",
      422,
    );
}

/** Lists every directory beneath a validated Source root as a "/"-separated
 * relative path. compile.sh mirrors exactly this set beneath the output root;
 * like that step, the listing does not follow symbolic links. */
export async function listSourceDirectories(
  root: string,
): Promise<ReadonlySet<string>> {
  const found = new Set<string>(),
    pending = [""];
  while (pending.length > 0) {
    const parent = pending.pop() as string;
    const entries = await readdir(join(root, parent), { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const path = parent === "" ? entry.name : `${parent}/${entry.name}`;
      found.add(path);
      pending.push(path);
    }
  }
  return found;
}

export const rendererOutputTerminator = "\0".repeat(headerBytes);
export function rendererOutputCleanupCommand() {
  return ["-e", exporter, outputPath, "reset"];
}
const chunkBytes = 64 * 1024;
const pathDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export async function receiveRendererOutput(
  stream: Readable,
  staging: string,
  config: WorkerConfig,
): Promise<boolean> {
  let incoming: string | undefined;
  try {
    const input = new OutputReader(stream);
    if (!(await input.hasData())) return false;
    const header = await input.take(headerBytes);
    if (header.equals(mountFailureHeader) && !(await input.hasData()))
      throw new RendererOutputMountError(
        "The renderer stage could not verify its output mount",
      );
    incoming = await mkdtemp(`${staging}.incoming-`);
    await extractRendererOutput(input, header, incoming, config);
    await chmod(incoming, 0o770);
    await rename(incoming, staging);
  } catch (error) {
    stream.destroy();
    if (incoming !== undefined)
      await rm(incoming, { recursive: true, force: true });
    throw error;
  }
  return true;
}

async function extractRendererOutput(
  input: OutputReader,
  firstHeader: Buffer,
  staging: string,
  config: WorkerConfig,
) {
  const directories = new Set([""]);
  let files = 0,
    createdDirectories = 0,
    totalBytes = 0;
  for (let header = firstHeader; ; header = await input.take(headerBytes)) {
    const kind = header[0];
    const nameBytes = header.readUInt32BE(1);
    const size = Number(header.readBigUInt64BE(5));
    if (kind === 0 && nameBytes === 0 && size === 0 && !(await input.hasData()))
      return;
    if ((kind !== 1 && kind !== 2) || nameBytes < 1 || nameBytes >= 4096)
      throw invalidOutput();
    const pathBuffer = await input.take(nameBytes);
    let name: string;
    try {
      name = pathDecoder.decode(pathBuffer);
    } catch {
      throw invalidOutput();
    }
    const parts = name.split("/");
    if (
      pathBuffer.some((byte) => byte < 32 || byte === 127) ||
      name.includes("\\") ||
      parts.some((part) => part === "" || part === "." || part === "..") ||
      !directories.has(parts.slice(0, -1).join("/"))
    )
      throw invalidOutput();
    const path = join(staging, name);
    if (kind === 1) {
      if (size !== 0 || directories.has(name)) throw invalidOutput();
      // Mirrored Source directories are bounded by the validated Source;
      // only directories the build added count toward the output limit.
      if (
        config.outputSourceDirectories?.has(name) !== true &&
        ++createdDirectories > config.maxOutputDirectoryCount
      )
        throw new AppError(
          "OUTPUT_DIRECTORY_LIMIT",
          "Renderer emitted too many output directories",
        );
      await mkdir(path, { mode: 0o770 });
      directories.add(name);
      continue;
    }
    if (++files > config.maxOutputFileCount)
      throw new AppError(
        "OUTPUT_FILE_LIMIT",
        "Renderer emitted too many output files",
      );
    if (
      !Number.isSafeInteger(size) ||
      size > config.maxOutputBytes - totalBytes
    )
      throw new AppError("OUTPUT_LIMIT", "Renderer output exceeds limit");
    totalBytes += size;
    const file = await open(path, "wx", 0o660);
    try {
      for (let remaining = size; remaining > 0;) {
        const chunk = await input.take(Math.min(remaining, chunkBytes));
        await file.writeFile(chunk);
        remaining -= chunk.length;
      }
    } finally {
      await file.close();
    }
  }
}

function invalidOutput() {
  return new AppError("UNSAFE_ARTIFACT", "Invalid renderer output stream");
}

class OutputReader {
  private readonly chunks: AsyncIterator<unknown>;
  private pending: Buffer = Buffer.alloc(0);

  constructor(stream: Readable) {
    this.chunks = stream[Symbol.asyncIterator]();
  }

  async hasData() {
    while (this.pending.length === 0) {
      const next = await this.chunks.next();
      if (next.done) return false;
      if (!Buffer.isBuffer(next.value)) throw invalidOutput();
      this.pending = next.value;
    }
    return true;
  }

  async take(length: number): Promise<Buffer> {
    if (!(await this.hasData())) throw invalidOutput();
    if (this.pending.length >= length) return this.consume(length);
    const result = Buffer.alloc(length);
    for (let offset = 0; offset < length;) {
      if (!(await this.hasData())) throw invalidOutput();
      const chunk = this.consume(
        Math.min(length - offset, this.pending.length),
      );
      offset += chunk.copy(result, offset);
    }
    return result;
  }

  private consume(length: number) {
    const value = this.pending.subarray(0, length);
    this.pending = this.pending.subarray(length);
    return value;
  }
}
