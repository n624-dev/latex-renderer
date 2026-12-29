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
const unavailable = () =>
  new AppError("FONT_UNAVAILABLE", "Font inspection unavailable", 503);

function mount(source: string, destination: string) {
  if (/[,"\r\n]/.test(source)) throw unavailable();
  return [
    "--mount",
    `type=bind,src=${source},dst=/work/${destination},readonly`,
  ];
}

function createArguments(
  config: InspectionConfig,
  label: string,
  format: string,
  size: number,
  timeout: number,
) {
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
    "latex-render-font-inspection-g0",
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

function exchange(id: string, bytes: Buffer, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn("docker", ["start", "--attach", "--interactive", id], {
      env: dockerEnvironment(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const response = Buffer.alloc(maxInspectionResponseBytes);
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

// Worker only, after normal Runtime and resource admission. No API-side
// Docker access. A successful result owns the exact bytes it describes.
export async function inspectFontIsolated(
  config: InspectionConfig,
  filename: string,
  input: Buffer,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (busy)
    throw new AppError(
      "FONT_UPLOAD_BUSY",
      "Font uploads are busy. Retry shortly.",
      503,
    );
  const format = fontInputFormat(filename, input);
  const label = "latex-renderer.font-inspection=" + randomUUID();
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
    await assertEngine(remaining());
    let id: string | undefined;
    let response: Buffer;
    const createTimeout = remaining();
    try {
      const created = (await runDocker(args, createTimeout)).trim();
      if (!/^[a-f0-9]{64}$/.test(created)) throw unavailable();
      id = created;
      remaining();
      response = await exchange(id, bytes, active);
    } finally {
      await cleanup(id, label);
    }
    remaining();
    const verified = verifyFontInspection(filename, bytes, response);
    remaining();
    return { bytes, ...verified };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof AppError && error.code === "INVALID_FONT") throw error;
    throw unavailable();
  } finally {
    busy = false;
  }
}
