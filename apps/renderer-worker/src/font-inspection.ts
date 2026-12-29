import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { AppError } from "@latex-renderer/shared";
import { rendererRuntimeDigest, type WorkerConfig } from "./config.js";
import {
  dockerEnvironment,
  dockerStopVerified,
  rendererIsolationArguments,
  rendererProcessLimits,
  runDocker,
  validateDockerIsolation,
  validateDockerMemoryLimits,
} from "./docker.js";
import {
  fontInputFormat,
  maxInspectionResponseBytes,
  verifyFontInspection,
} from "./font-inspection-result.js";
import { MIB } from "./memory-plan.js";
import { prepareFontArchive } from "./font-archive-inspection.js";
import {
  prepareFontSupply,
  type FontSupplyInput,
} from "./font-supply-inspection.js";

type InspectionConfig = Pick<
  WorkerConfig,
  | "image"
  | "containerUid"
  | "containerGid"
  | "maximumMemoryBytes"
  | "containerMemoryBytes"
  | "jobTimeoutMs"
  | "seccompProfile"
  | "apparmorProfile"
>;
const release = new URL("../../../", import.meta.url);
const readerName = "latex-render-font-inspection-g0";
const labelPrefix = "latex-renderer.font-inspection=";
const unavailable = () =>
  new AppError("FONT_UNAVAILABLE", "Font inspection unavailable", 503);

function mount(source: string, destination: string) {
  if (/[,"\r\n]/.test(source)) throw unavailable();
  return [
    "--mount",
    `type=bind,src=${source},dst=/work/${destination},readonly`,
  ];
}

function inspectionMemory(config: InspectionConfig) {
  const { image, seccompProfile, containerUid, containerGid, apparmorProfile } =
    config;
  const uid = process.getuid?.();
  const memory = Math.min(
    512 * MIB,
    config.maximumMemoryBytes ?? 512 * MIB,
    config.containerMemoryBytes ?? 512 * MIB,
  );
  if (
    !uid ||
    !process.geteuid?.() ||
    process.env.DOCKER_HOST !== `unix:///run/user/${uid}/docker.sock` ||
    process.env.DOCKER_CONTEXT !== undefined ||
    rendererRuntimeDigest(image) !== image ||
    ![containerUid, containerGid].every(
      (id) => Number.isSafeInteger(id) && id > 0 && id <= 2147483647,
    ) ||
    !Number.isSafeInteger(memory) ||
    memory < 128 * MIB ||
    memory % (64 * MIB) !== 0 ||
    apparmorProfile !== undefined ||
    ![
      "/etc/latex-renderer/seccomp.json",
      fileURLToPath(new URL("deploy/security/seccomp.json", release)),
    ].includes(seccompProfile)
  )
    throw unavailable();
  return memory;
}

function createArguments(
  config: InspectionConfig,
  label: string,
  format: string,
  size: number,
  timeout: number,
) {
  const memory = inspectionMemory(config);
  const { image, seccompProfile, containerUid, containerGid, apparmorProfile } =
    config;

  // Docker reserves this name atomically across processes. Only clean up our
  // own ID, even on cancellation or an ambiguous create acknowledgment.
  return [
    "create",
    "--rm",
    "--interactive",
    "--init",
    "--pull",
    "never",
    "--name",
    readerName,
    "--label",
    label,
    "--no-healthcheck",
    "--ipc",
    "none",
    "--cgroupns",
    "private",
    ...rendererIsolationArguments({
      containerUid,
      containerGid,
      seccompProfile,
      apparmorProfile,
    }),
    "--pids-limit",
    "32",
    "--cpus",
    "1",
    "--memory",
    String(memory),
    "--memory-swap",
    String(memory),
    ...rendererProcessLimits(0),
    "--ulimit",
    "core=0:0",
    ...mount(process.execPath, "node"),
    ...mount(
      fileURLToPath(
        new URL("packages/renderer-core/dist/font-inspector.js", release),
      ),
      "font-inspector.mjs",
    ),
    ...mount(
      fileURLToPath(
        new URL("packages/renderer-core/dist/font-structure.js", release),
      ),
      "font-structure.js",
    ),
    ...(["zip", "reviewed-zip", "debian-main"].includes(format)
      ? [
          ...["font-archive", "font-zip", "font-debian"].flatMap((name) =>
            mount(
              fileURLToPath(
                new URL(`packages/renderer-core/dist/${name}.js`, release),
              ),
              name + ".js",
            ),
          ),
          ...mount(
            fileURLToPath(
              new URL("packages/shared/dist/source-path.js", release),
            ),
            "source-path.js",
          ),
        ]
      : []),
    "--entrypoint",
    "/usr/bin/timeout",
    image,
    "--signal=KILL",
    String(timeout / 1000),
    "/work/node",
    "/work/font-inspector.mjs",
    format,
    String(size),
  ];
}

async function assertEngine(timeout: number) {
  const info = await runDocker(
    [
      "info",
      "--format",
      "{{json .SecurityOptions}}\n{{.MemoryLimit}} {{.SwapLimit}}",
    ],
    timeout,
  );
  const [options, limits] = info.trim().split("\n");
  if (!options || !limits) throw unavailable();
  const security: unknown = JSON.parse(options);
  if (
    !Array.isArray(security) ||
    !security.includes("name=rootless") ||
    !security.some(
      (option: unknown) =>
        typeof option === "string" && /^name=seccomp(?:,|$)/.test(option),
    )
  )
    throw unavailable();
  validateDockerIsolation(options, undefined, false);
  validateDockerMemoryLimits(limits);
}

function exchange(
  id: string,
  bytes: Buffer,
  signal: AbortSignal,
  limit: number,
  prefix?: Buffer,
) {
  signal.throwIfAborted();
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn("docker", ["start", "--attach", "--interactive", id], {
      env: dockerEnvironment(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const response = Buffer.alloc(limit);
    let size = 0,
      diagnostics = 0,
      failed = false;
    const stop = () => {
      if (failed) return;
      failed = true;
      child.stdin.destroy();
      child.kill("SIGKILL");
    };
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", stop);
    child.stdin.once("error", stop);
    child.stdout.once("error", stop);
    child.stderr.once("error", stop);
    child.stderr.on("data", (chunk: Buffer) => {
      diagnostics += chunk.length;
      if (diagnostics > 16_384) stop();
    });
    child.stdout.on("data", (chunk: Buffer) => {
      if (chunk.length > response.length - size) stop();
      else if (!failed) size += chunk.copy(response, size);
    });
    child.once("close", (code, killed) => {
      signal.removeEventListener("abort", stop);
      if (failed || killed || signal.aborted || !child.stdin.writableFinished)
        reject(unavailable());
      else if (code === 65)
        reject(
          new AppError("INVALID_FONT", "Invalid or unsupported font", 400),
        );
      else if (code !== 0) reject(unavailable());
      else resolve(response.subarray(0, size));
    });
    if (prefix) child.stdin.write(prefix);
    child.stdin.end(bytes);
  });
}

async function cleanup(id: string | undefined, label: string) {
  const owned =
    id ??
    (
      await runDocker(
        ["ps", "-aq", "--no-trunc", "--filter", "label=" + label],
        2000,
      )
    ).trim();
  if (!owned) return;
  if (!/^[a-f0-9]{64}$/.test(owned)) throw unavailable();
  await dockerStopVerified(owned, true);
}

let busy = false;

// Called under the same exclusive Worker lock as create. The fixed name
// alone is never proof of ownership, including for a stopped container.
export async function recoverFontContainer(
  config: InspectionConfig,
  attempt: string,
) {
  if (
    busy ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      attempt,
    )
  )
    throw unavailable();
  const label = labelPrefix + attempt;
  inspectionMemory(config);
  await assertEngine(5000);
  const owned = (
    await runDocker(
      [
        "ps",
        "-aq",
        "--no-trunc",
        "--filter",
        "name=^/" + readerName + "$",
        "--filter",
        "label=" + label,
      ],
      2000,
    )
  ).trim();
  if (!owned) return;
  if (!/^[a-f0-9]{64}$/.test(owned)) throw unavailable();
  await dockerStopVerified(owned, true);
}

type Journal = {
  record(attempt: string): Promise<void>;
  clear(): Promise<void>;
};

export async function inspectFontIsolated(
  config: InspectionConfig,
  filename: string,
  input: Buffer,
  signal: AbortSignal,
  journal?: Journal,
) {
  signal.throwIfAborted();
  const format = fontInputFormat(filename, input);
  return runInspection(config, input, signal, journal, {
    format,
    limit: maxInspectionResponseBytes,
    verify: (bytes, response) => ({
      bytes,
      ...verifyFontInspection(filename, bytes, response),
    }),
  });
}

// Separate from the unchanged upload and unsigned pack protocol.
export async function inspectFontSupplyIsolated(
  config: InspectionConfig,
  supply: FontSupplyInput,
  input: Buffer,
  signal: AbortSignal,
  journal?: Journal,
) {
  signal.throwIfAborted();
  return runInspection(
    config,
    input,
    signal,
    journal,
    prepareFontSupply(supply, input),
  );
}

export async function inspectFontArchiveIsolated(
  config: InspectionConfig,
  supply: FontSupplyInput,
  input: Buffer,
  signal: AbortSignal,
  journal?: Journal,
) {
  signal.throwIfAborted();
  return runInspection(
    config,
    input,
    signal,
    journal,
    prepareFontArchive(supply, input),
  );
}

// Worker only, after normal Runtime and resource admission. No API-side
// Docker access. A successful result owns the exact bytes it describes.
async function runInspection<T>(
  config: InspectionConfig,
  input: Buffer,
  signal: AbortSignal,
  journal: Journal | undefined,
  {
    format,
    limit,
    verify,
    checkInput,
    prefix,
  }: {
    format: string;
    limit: number;
    prefix?: Buffer;
    checkInput?: (bytes: Buffer) => void;
    verify: (bytes: Buffer, response: Buffer) => T;
  },
) {
  signal.throwIfAborted();
  if (busy)
    throw new AppError(
      "FONT_UPLOAD_BUSY",
      "Font uploads are busy. Retry shortly.",
      503,
    );
  const attempt = randomUUID();
  const label = labelPrefix + attempt;
  if (!Number.isSafeInteger(config.jobTimeoutMs) || config.jobTimeoutMs < 1)
    throw unavailable();
  const timeout = Math.min(60_000, config.jobTimeoutMs);
  const args = createArguments(config, label, format, input.length, timeout);
  const deadline = performance.now() + timeout;
  const active = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  const remaining = () => {
    active.throwIfAborted();
    const ms = Math.floor(deadline - performance.now());
    if (ms < 1) throw unavailable();
    return Math.min(ms, 5000);
  };
  busy = true;
  try {
    const bytes = Buffer.from(input);
    checkInput?.(bytes);
    await assertEngine(remaining());
    await journal?.record(attempt);
    let id: string | undefined;
    let response: Buffer;
    const createTimeout = remaining();
    try {
      const created = (await runDocker(args, createTimeout)).trim();
      if (!/^[a-f0-9]{64}$/.test(created)) throw unavailable();
      id = created;
      remaining();
      response = await exchange(id, bytes, active, limit, prefix);
    } finally {
      await cleanup(id, label);
      await journal?.clear();
    }
    remaining();
    const verified = verify(bytes, response);
    remaining();
    return verified;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof AppError && error.code === "INVALID_FONT") throw error;
    throw unavailable();
  } finally {
    busy = false;
  }
}
