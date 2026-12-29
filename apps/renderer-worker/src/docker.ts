import { fontCommand } from "./render-fonts.js";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { rendererOutputMemory, type WorkerConfig } from "./config.js";
import {
  containerObservationProbe,
  type ContainerObservation,
} from "./container-memory.js";
import { MIB, RENDER_MEMORY_MAX } from "./memory-plan.js";
import { readLocalBaseMetadata } from "../../../deploy/scripts/base-native-identity.mjs";
import { withContainerEngine } from "../../../deploy/scripts/on-demand-engine.mjs";
import type { WorkerJobRow } from "@latex-renderer/database";
import {
  rendererOutputPool,
  type OutputEffectiveness,
} from "../../../deploy/scripts/renderer-output-settings.mjs";
import {
  projectIdentity,
  rendererScopedProfile,
} from "../../../deploy/scripts/scoped-renderer-storage.mjs";
import {
  assertRendererOutputDisk,
  outputLimitDelayMs,
  readOutputLimits,
  receiveRendererOutput,
  RendererOutputMountError,
  rendererOutputCommand,
  rendererOutputCleanupCommand,
  rendererOutputMount,
  rendererOutputMountFailure,
  rendererOutputProbeWrite,
  rendererOutputTerminator,
} from "./renderer-output.js";

const rendererCpus = 1.5;
const rendererPids = 128;
const rendererTemporaryMiB = 256;
const rendererTemporaryInodes = 32_768;
const rendererOpenFiles = 256;

function rendererWorkingMemory(config: WorkerConfig) {
  return (
    config.containerMemoryBytes ??
    config.maximumMemoryBytes ??
    RENDER_MEMORY_MAX
  );
}

export function rendererContainerLimits(config: WorkerConfig) {
  const memoryBytes =
    rendererWorkingMemory(config) + rendererOutputMemory(config);
  return {
    memoryBytes,
    memoryAndSwapBytes: memoryBytes + (config.maximumSwapBytes ?? 0),
    temporaryBytes: rendererTemporaryMiB * MIB,
    cpus: rendererCpus,
    pids: rendererPids,
  };
}

export interface RendererStageOptions {
  mode: "pdf" | "svg" | "preview" | "inspection";
  pdfDirectory?: string;
  page?: number;
  /** A page with another size than the default preview. */
  variant?: { sequence: number; script: string; arguments: readonly string[] };
  deferFirstPreview?: boolean;
  outputs?: readonly ("pdf" | "svg")[];
  reuseInputChecks?: boolean;
  inspectionScript?: string;
  inspectionArguments?: readonly string[];
}

// stderr also carries renderer measurements and can contain credentials.
// Keep the tail for the stage caller, but log only fixed launch diagnostics.
const launchReasons = [
  "Renderer output limits unavailable",
  "No such image",
  "Unable to find image",
  "Pull access denied",
  "Invalid reference format",
  "Cannot connect to the Docker daemon",
  "Permission denied",
  "Operation not permitted",
  "No space left on device",
  "Read-only file system",
  "Executable file not found",
  "No such file or directory",
  "Exec format error",
  "OCI runtime create failed",
];

export function observeRendererStderr(
  child: ChildProcessByStdio<null, Readable, Readable>,
  jobId: string,
  stage: RendererStageOptions["mode"],
  state: { readonly timedOut: boolean },
) {
  let tail = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    tail = (tail + chunk).slice(-16_384);
  });
  // Use the real exit code, before cleanup can throw. A signal also maps
  // to 125 in the processors, but is not a container launch failure.
  child.once("close", (exitCode) => {
    if (
      state.timedOut ||
      (exitCode !== 125 && exitCode !== 126 && exitCode !== 127)
    )
      return;
    const diagnostic = tail
      .split("\n")
      .filter((line) => !line.includes("RENDERER_"))
      .join("\n")
      .toLowerCase();
    const reason =
      launchReasons.find((value) => diagnostic.includes(value.toLowerCase())) ??
      (exitCode === 126
        ? "Container command cannot be invoked"
        : exitCode === 127
          ? "Container command not found"
          : "Docker failed to start the container");
    console.error(
      JSON.stringify({
        event: "renderer_worker.container_start_failed",
        jobId,
        stage,
        exitCode,
        reason,
      }),
    );
  });
  return () => tail;
}

export function spawnRenderer(
  config: WorkerConfig,
  jobId: string,
  leaseGeneration: number,
  extracted: string,
  staging: string,
  entrypoint = "main.tex",
  outputs: readonly string[] = ["pdf"],
  stage?: RendererStageOptions,
  engine?: WorkerJobRow["engine"],
) {
  const containerName = rendererContainerName(
    jobId,
    leaseGeneration,
    stage?.mode === "inspection"
      ? "inspection"
      : stage?.mode === "preview"
        ? stage.page
        : undefined,
    stage?.variant?.sequence,
  );
  const args = rendererRunArguments(
    config,
    jobId,
    extracted,
    entrypoint,
    outputs,
    leaseGeneration,
    stage,
    engine,
    staging,
  );
  const disk = config.outputDisk;
  const directory =
    disk && join(disk.pool ?? rendererOutputPool, containerName);
  const workspace = directory
    ? createOutputWorkspace(config, directory)
    : undefined;
  const process = spawnDocker(args, config.outputLockFd);
  const output = config.outputMonitored
    ? undefined
    : receiveRendererOutput(process.stdout, staging, config).catch(
        (error: unknown) => {
          if (error instanceof RendererOutputMountError) return error;
          process.stdout.destroy();
          process.kill("SIGKILL");
          return error instanceof Error
            ? error
            : new Error("Renderer output transfer failed", { cause: error });
        },
      );
  let observation: ContainerObservation | undefined;
  if (stage?.mode !== "preview" && stage?.mode !== "inspection") {
    const probe = containerObservationProbe(
      containerName,
      (name) =>
        runDocker(
          ["inspect", "--format", "{{.Id}} {{.State.Pid}}", name],
          2000,
        ),
      (directory) => config.observeContainerCgroup?.(dirname(directory)),
    );
    let busy = false,
      closed = false;
    const timer = setInterval(() => {
      if (busy || closed) return;
      busy = true;
      void probe()
        .then((sample) => {
          if (closed || sample === undefined) return;
          observation = sample;
          if (sample.memoryPeakBytes !== null && sample.memoryPeakBytes > 0)
            config.observeContainerMemory?.(
              `${containerName}:${stage?.mode ?? "all"}`,
              sample.memoryPeakBytes,
            );
        })
        .catch(() => {})
        .finally(() => {
          busy = false;
        });
    }, 1000);
    timer.unref();
    const stop = () => {
      closed = true;
      clearInterval(timer);
    };
    process.once("close", stop);
    process.once("error", stop);
  }
  const metrics: { observation?: () => ContainerObservation | undefined } = {
    observation: () => observation,
  };
  const transfer: { output?: Promise<boolean | Error>; telemetry?: Readable } =
    output === undefined ? {} : { output, telemetry: process.stderr };
  return {
    process,
    containerName,
    ...metrics,
    ...transfer,
    ...(disk &&
      directory &&
      workspace && {
        verifyOutput: outputVerifier(config, disk, directory, workspace),
        releaseOutput: async () => {
          let removed;
          try {
            removed = removeEmptyOutputDirectory(directory);
          } catch (cause) {
            throw new RendererCleanupDeferred(
              "Cannot remove renderer workspace",
              { cause },
              { reason: "output_cleanup", operation: "cleanup_remove" },
            );
          }
          if (!removed)
            await clearRendererOutputAttempt(
              config,
              containerName,
              directory,
              disk.scoped?.filesystem === "btrfs",
            );
        },
      }),
    ...(config.outputDisk?.scoped &&
      directory && { monitoredDirectory: directory }),
  };
}

/** Checks a running stage's output storage. The caller stops the stage when it throws. */
export function outputVerifier(
  config: WorkerConfig,
  disk: NonNullable<WorkerConfig["outputDisk"]>,
  directory: string,
  workspace: ReturnType<typeof createOutputWorkspace>,
) {
  const { protection, totals: prepared } = workspace;
  let limitsVerifiedAt = performance.now();
  return () => {
    try {
      const current = readOutputLimits(disk, config);
      const identity = verifyOutputWorkspace(disk, directory, protection);
      if (
        identity.dev !== workspace.identity.dev ||
        identity.ino !== workspace.identity.ino ||
        (current &&
          protection.byteLimitEffective &&
          !current.byteLimitEffective) ||
        (current &&
          protection.fileCountLimitEffective &&
          !current.fileCountLimitEffective)
      )
        throw new Error(
          "Renderer stage output identity or enforcement changed",
        );
      if (current) {
        limitsVerifiedAt = performance.now();
        return;
      }
      const { blocks, files } = outputTotals(disk);
      if (
        (protection.byteLimitEffective && blocks !== prepared.blocks) ||
        (protection.fileCountLimitEffective && files !== prepared.files)
      )
        throw new Error(
          "Renderer stage output identity or enforcement changed",
        );
      if (performance.now() - limitsVerifiedAt >= outputLimitDelayMs)
        throw new Error(
          "The renderer output project hard limits could not be read",
        );
    } catch (error) {
      throw outputUnavailable(config, error, "workspace_monitor");
    }
  };
}

// The filesystem reports a project's limits as its totals. Unlike the quota
// reader this needs no other process, so it still shows a removed or raised
// limit while that reader is delayed.
function outputTotals(disk: NonNullable<WorkerConfig["outputDisk"]>) {
  const { blocks, files } = statfsSync(disk.pool ?? rendererOutputPool, {
    bigint: true,
  });
  return { blocks, files };
}

function outputUnavailable(
  config: WorkerConfig,
  cause: unknown,
  operation: "workspace_prepare" | "workspace_monitor" | "mount_check",
) {
  const detail =
    cause instanceof Error
      ? cause.message
      : "Output storage could not be verified";
  const underlying =
    operation === "workspace_prepare" &&
    cause instanceof Error &&
    cause.cause instanceof Error
      ? cause.cause
      : cause;
  const error = new RendererOutputUnavailable(
    detail,
    { cause: underlying },
    {
      reason: "output_verification",
      operation,
      ...(underlying instanceof Error &&
        underlying.message ===
          "The renderer output project hard limits could not be read" && {
          causeCode: "quota_read_failed",
        }),
    },
  );
  config.outputVerificationFailed?.(error.message);
  return error;
}

function verifyOutputWorkspace(
  disk: NonNullable<WorkerConfig["outputDisk"]>,
  directory: string,
  protection: OutputEffectiveness,
) {
  const identity = lstatSync(directory, { bigint: true });
  const scoped = disk.scoped?.quota;
  const project =
    scoped?.kind === "project" &&
    (protection.byteLimitEffective || protection.fileCountLimitEffective)
      ? scoped.project
      : disk.project;
  if (
    !identity.isDirectory() ||
    identity.dev !==
      lstatSync(disk.pool ?? rendererOutputPool, { bigint: true }).dev ||
    (project !== undefined && projectIdentity(directory) !== String(project))
  )
    throw new Error("Renderer stage output project inheritance changed");
  return identity;
}

export function createOutputWorkspace(config: WorkerConfig, directory: string) {
  const disk = config.outputDisk;
  if (!disk) throw new Error("Missing renderer output allocation");
  try {
    // A busy host can delay the read. Try again before giving up the Job's attempt.
    const protection =
      readOutputLimits(disk, config) ??
      readOutputLimits(disk, config) ??
      assertRendererOutputDisk(disk, config);
    mkdirSync(directory, { mode: 0o770 });
    // Everything that can fail is read here, before the container starts.
    return {
      protection,
      identity: verifyOutputWorkspace(disk, directory, protection),
      totals: outputTotals(disk),
    };
  } catch (error) {
    throw outputUnavailable(
      config,
      new Error(
        `Could not prepare renderer output workspace: ${error instanceof Error ? error.message : "verification failed"}`,
        { cause: error },
      ),
      "workspace_prepare",
    );
  }
}

export function removeEmptyOutputDirectory(directory: string): boolean {
  try {
    rmdirSync(directory);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return true;
    if (code === "ENOTEMPTY" || code === "EEXIST" || code === "EACCES")
      return false;
    throw error;
  }
}

function spawnDocker(
  args: readonly string[],
  fd?: number,
): ChildProcessByStdio<null, Readable, Readable> {
  const child = spawn("docker", args, {
    stdio: ["ignore", "pipe", "pipe", ...(fd === undefined ? [] : [fd])],
    env: dockerEnvironment(),
  });
  if (child.stdin !== null || child.stdout === null || child.stderr === null)
    throw new Error("Docker subprocess pipes were not created");
  return child as ChildProcessByStdio<null, Readable, Readable>;
}
export function rendererRunArguments(
  config: WorkerConfig,
  jobId: string,
  extracted: string,
  entrypoint = "main.tex",
  outputs: readonly string[] = ["pdf"],
  leaseGeneration = 0,
  stage?: RendererStageOptions,
  engine?: WorkerJobRow["engine"],
  staging?: string,
): string[] {
  if (config.outputState?.backend === "unavailable")
    throw new Error(
      config.outputState.fallbackReason ??
        "Configured output storage is unavailable",
    );
  if (config.outputMonitored && staging === undefined)
    throw new Error("Monitored output requires a staging directory");
  const conversion = stage?.mode === "preview" || stage?.mode === "inspection";
  const inspectionScript =
    stage?.mode === "inspection" ? stage.inspectionScript : undefined;
  if (stage?.mode === "inspection" && !inspectionScript)
    throw new Error("Missing PDF inspector");
  const script = inspectionScript ?? stage?.variant?.script;
  const maximum = config.maximumMemoryBytes ?? RENDER_MEMORY_MAX;
  const memory = rendererWorkingMemory(config);
  // Custom PNG dimensions were measured with tmpfs inside the memory
  // budget and no swap, independently of the compile settings.
  const swap = stage?.variant ? 0 : (config.maximumSwapBytes ?? 0);
  const outputMemory = stage?.variant ? 0 : rendererOutputMemory(config);
  if (
    !Number.isSafeInteger(memory) ||
    memory < 128 * MIB ||
    memory > maximum ||
    memory % (64 * MIB) !== 0 ||
    !Number.isSafeInteger(maximum) ||
    maximum < 128 * MIB ||
    maximum % (64 * MIB) !== 0 ||
    !Number.isSafeInteger(swap) ||
    swap < 0 ||
    swap % (64 * MIB) !== 0 ||
    !Number.isSafeInteger(maximum + swap + outputMemory)
  )
    throw new Error("Invalid worker-selected renderer memory cap");
  const stageMemory =
    (conversion ? Math.min(memory, 256 * MIB) : memory) + outputMemory;
  const memoryArgument =
    stageMemory === RENDER_MEMORY_MAX
      ? "1g"
      : stageMemory === 256 * MIB
        ? "256m"
        : String(stageMemory);
  const swapArgument = swap === 0 ? memoryArgument : String(stageMemory + swap);
  if ((stage?.mode === "svg" || conversion) && stage.pdfDirectory === undefined)
    throw new Error("Conversion stage requires an immutable PDF checkpoint");
  if (
    stage?.mode === "preview" &&
    (!Number.isSafeInteger(stage.page) ||
      (stage.page ?? 0) < 1 ||
      (stage.page ?? 0) > 100)
  )
    throw new Error("Invalid preview page");
  if (
    stage?.reuseInputChecks &&
    (stage.mode !== "pdf" || !stage.deferFirstPreview)
  )
    throw new Error("Work cache requires a Draft PDF stage");
  // A compile also writes scratch files, such as font caches, to its 256 MiB
  // /tmp. The output quota bounds the total in /work/output, so cap each
  // file at the larger of the two instead of the smaller Draft stage limit.
  const fileSize = conversion
    ? Math.min(config.maxOutputBytes, 10 * MIB)
    : Math.max(config.maxOutputBytes, rendererTemporaryMiB * MIB);
  // Older images cannot select non-Lua engines, but still use the same
  // default entrypoint for LuaLaTeX, PDF inspection and saved PDF previews.
  let command =
    script !== undefined
      ? [
          "/bin/sh",
          "-ec",
          script,
          "pdf-inspector",
          ...(stage?.inspectionArguments ?? stage?.variant?.arguments ?? []),
        ]
      : [
          engine === undefined || engine === "lualatex" || conversion
            ? "/opt/renderer/compile.sh"
            : "/opt/renderer/compile-with-engine.sh",
        ];
  const fonts = conversion ? undefined : config.renderFonts;
  if (fonts?.length) command = fontCommand(fonts, command);
  const containerName = rendererContainerName(
    jobId,
    leaseGeneration,
    stage?.mode === "inspection"
      ? "inspection"
      : stage?.mode === "preview"
        ? stage.page
        : undefined,
    stage?.variant?.sequence,
  );
  return [
    "run",
    "--rm",
    "--init",
    "--name",
    containerName,
    "--label",
    `latex-renderer.job=${jobId}`,
    "--label",
    `latex-renderer.lease-generation=${leaseGeneration}`,
    ...rendererIsolationArguments(config),
    "--pids-limit",
    String(rendererPids),
    "--cpus",
    String(rendererCpus),
    "--memory",
    memoryArgument,
    "--memory-swap",
    swapArgument,
    ...rendererProcessLimits(fileSize),
    "--tmpfs",
    `/tmp:rw,noexec,nosuid,nodev,size=${rendererTemporaryMiB}m,nr_inodes=${rendererTemporaryInodes},uid=${config.containerUid},gid=${config.containerGid}`,
    ...(config.outputMonitored
      ? ["--mount", `type=bind,src=${staging ?? ""},dst=/work/output`]
      : rendererOutputMountArguments(
          config,
          join(config.outputDisk?.pool ?? rendererOutputPool, containerName),
        )),
    "--env",
    `LATEX_ENTRYPOINT=${entrypoint}`,
    "--env",
    `LATEX_OUTPUTS=${outputs.join(",")}`,
    ...(conversion ? [] : ["--env", "LATEX_RENDER_TELEMETRY=1"]),
    ...(config.reproducibilityEpoch === undefined || conversion
      ? []
      : [
          "--env",
          `SOURCE_DATE_EPOCH=${config.reproducibilityEpoch}`,
          "--env",
          "FORCE_SOURCE_DATE=1",
          "--env",
          "TZ=UTC",
        ]),
    ...(engine === undefined || engine === "lualatex" || conversion
      ? []
      : ["--env", `LATEX_ENGINE=${engine}`]),
    "--env",
    `MAX_SVG_OBJECTS=${config.maxSvgObjects}`,
    "--env",
    `MAX_SVG_BYTES=${config.maxSvgBytes}`,
    "--env",
    `MAX_SVG_TOTAL_BYTES=${config.maxSvgTotalBytes}`,
    "--env",
    `SVG_CONVERSION_TIMEOUT_SECONDS=${config.svgConversionTimeoutSeconds}`,
    "--mount",
    `type=bind,src=${extracted},dst=/work/input,readonly`,
    // qpdf's host profile can restrict reads by path. Keep TeX's original
    // paths (including SyncTeX records) and give preflight the same files.
    ...(stage === undefined || stage.mode === "pdf"
      ? ["--mount", `type=bind,src=${extracted},dst=/mnt/input,readonly`]
      : []),
    ...(fonts?.flatMap(({ path, filename }) => [
      "--mount",
      `type=bind,src=${path},dst=/work/fonts/${filename},readonly`,
    ]) ?? []),
    ...(stage === undefined
      ? []
      : ["--env", `LATEX_RENDER_STAGE=${stage.mode}`]),
    ...(stage?.mode === "pdf" && stage.deferFirstPreview
      ? ["--env", "LATEX_FIRST_PREVIEW=deferred"]
      : []),
    ...(stage?.reuseInputChecks ? ["--env", "LATEX_REUSE_INPUT_CHECKS=1"] : []),
    ...(stage?.mode === "preview"
      ? ["--env", `LATEX_PREVIEW_PAGE=${stage.page ?? 0}`]
      : []),
    ...(stage?.pdfDirectory === undefined
      ? []
      : [
          "--mount",
          `type=bind,src=${stage.pdfDirectory},dst=${stage.mode === "inspection" ? "/mnt/pdf" : "/work/pdf"},readonly`,
        ]),
    "--entrypoint",
    "/bin/sh",
    config.image,
    ...(config.outputMonitored
      ? ["-c", 'exec "$@"', "renderer", ...command]
      : rendererOutputCommand(config, command)),
  ];
}

function rendererOutputMountArguments(
  config: WorkerConfig,
  directory: string,
): string[] {
  return config.outputDisk === undefined
    ? ["--tmpfs", rendererOutputMount(config)]
    : [
        "--label",
        "latex-renderer.output=disk",
        "--mount",
        outputBind(config, directory),
      ];
}

function outputBind(config: WorkerConfig, directory: string): string {
  return `type=bind,src=${directory},dst=/work/output${config.outputDisk?.scoped ? ",bind-recursive=disabled" : ""}`;
}

export function rendererProcessLimits(fileSize: number): string[] {
  return [
    "--ulimit",
    `fsize=${fileSize}:${fileSize}`,
    "--ulimit",
    `nofile=${rendererOpenFiles}:${rendererOpenFiles}`,
  ];
}

export function rendererIsolationArguments(
  config: Pick<
    WorkerConfig,
    | "containerUid"
    | "containerGid"
    | "seccompProfile"
    | "apparmorProfile"
    | "outputDisk"
  >,
  profile?: string,
): string[] {
  return [
    "--network",
    "none",
    "--read-only",
    "--log-driver",
    "none",
    "--user",
    `${config.containerUid}:${config.containerGid}`,
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--security-opt",
    `seccomp=${profile ?? (config.outputDisk?.scoped?.filesystem === "btrfs" ? rendererScopedProfile : config.seccompProfile)}`,
    ...(config.apparmorProfile === undefined
      ? []
      : ["--security-opt", `apparmor=${config.apparmorProfile}`]),
  ];
}

export function assertRendererOutput(
  output: boolean | Error | undefined,
  exitCode: number,
  config: WorkerConfig,
): void {
  if (output instanceof RendererOutputMountError)
    throw outputUnavailable(config, output, "mount_check");
  if (output instanceof Error) throw output;
  if (output === false && exitCode === 0)
    throw new Error("Renderer did not export its output");
}
export function rendererContainerName(
  jobId: string,
  leaseGeneration: number,
  previewPage?: number | "inspection",
  previewVariant?: number,
): string {
  if (!/^[A-Za-z0-9_-]+$/.test(jobId))
    throw new Error("Invalid renderer job identifier");
  if (!Number.isSafeInteger(leaseGeneration) || leaseGeneration < 0)
    throw new Error("Worker lease generation is invalid");
  if (
    previewPage !== undefined &&
    previewPage !== "inspection" &&
    (!Number.isSafeInteger(previewPage) || previewPage < 1 || previewPage > 100)
  )
    throw new Error("Invalid preview page");
  if (
    previewVariant !== undefined &&
    (!Number.isSafeInteger(previewVariant) || previewVariant < 1)
  )
    throw new Error("Invalid preview variant");
  return `latex-render-${jobId}${previewPage === undefined ? "" : previewPage === "inspection" ? "-inspect" : `-p${previewPage}${previewVariant === undefined ? "" : `v${previewVariant}`}`}-g${leaseGeneration}`;
}
export async function dockerStop(name: string): Promise<void> {
  await dockerStopVerified(name);
}
export async function dockerStopVerified(
  identifier: string,
  checkFirst = false,
): Promise<void> {
  if (
    !/^[a-f0-9]{12,64}$/.test(identifier) &&
    !/^latex-render-[A-Za-z0-9_-]+-g[0-9]+$/.test(identifier)
  )
    throw new Error("Invalid renderer container identifier");
  const deadline = performance.now() + 15_000;
  const command = (args: readonly string[], limit: number) => {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) throw new Error("Renderer cleanup deadline exceeded");
    return runDocker(args, Math.min(limit, remaining));
  };
  const selector = /^[a-f0-9]{12,64}$/.test(identifier)
    ? `id=${identifier}`
    : `name=^${identifier}$`;
  // A failed read neither invalidates a completed export nor proves that
  // --rm finished. Retry only the read, within the original cleanup deadline.
  const present = async () => {
    for (let attempts = 1; ; attempts++) {
      try {
        const listed = (
          await command(["ps", "-aq", "--filter", selector], 2_000)
        ).trim();
        if (attempts > 1)
          console.warn(
            JSON.stringify({
              event: "renderer_worker.container_read_recovered",
              operation: "container_list",
              attempts,
              present: listed !== "",
            }),
          );
        return listed !== "";
      } catch (cause) {
        const pause = 100 * attempts;
        if (attempts >= 3 || performance.now() + pause >= deadline)
          throw new RendererCleanupDeferred(
            "Cannot verify renderer container removal",
            { cause },
            {
              reason: "container_state_unavailable",
              operation: "container_list",
              attempts,
            },
          );
        await delay(pause);
      }
    }
  };
  if (checkFirst && !(await present())) return;
  await command(["stop", "--time", "2", identifier], 5_000).catch(
    () => undefined,
  );
  await command(["kill", identifier], 2_000).catch(() => undefined);
  if (!(await present())) return;
  // stop/kill acknowledgements do not prove that --rm has finished removing
  // the container. Remove only this exact lease generation, then wait for
  // confirmed absence. An unavailable daemon never counts as successful cleanup.
  await command(["rm", "--force", identifier], 3_000).catch(() => undefined);
  const confirmationDeadline = Math.min(
    deadline - 1_000,
    performance.now() + 5_000,
  );
  while (performance.now() < confirmationDeadline) {
    if (!(await present())) return;
    const remaining = Math.floor(confirmationDeadline - performance.now());
    if (remaining > 0) await delay(Math.min(250, remaining));
  }
  const result = await command(
    ["inspect", "--format", "{{.State.Status}}", identifier],
    1_000,
  ).catch(() => "unavailable");
  const state =
    /^(created|running|paused|restarting|removing|exited|dead)$/.test(
      result.trim(),
    )
      ? result.trim()
      : "unavailable";
  throw new RendererCleanupDeferred(
    `Renderer container could not be stopped: ${identifier} (state=${state})`,
    undefined,
    { reason: "container_present", operation: "container_stop", state },
  );
}
export async function assertDockerIsolation(
  config: WorkerConfig,
): Promise<void> {
  const output = await runDocker([
    "info",
    "--format",
    "{{json .SecurityOptions}}",
  ]).catch(() => "");
  validateDockerIsolation(
    output,
    config.apparmorProfile,
    process.env.ALLOW_ROOTFUL_DOCKER === "true",
  );
  if (config.outputDisk !== undefined && !output.includes("rootless"))
    throw new Error("The disk output volume requires Rootless Docker");
  const limits = await runDocker([
    "info",
    "--format",
    "{{.MemoryLimit}} {{.SwapLimit}}",
  ]).catch(() => "");
  validateDockerMemoryLimits(limits);
  if (config.dockerStorageRoot === undefined) {
    // Only used to check free space. Rendering does not depend on it.
    const root = await runDocker([
      "info",
      "--format",
      "{{.DockerRootDir}}",
    ]).catch(() => "");
    if (isAbsolute(root.trim())) config.dockerStorageRoot = root.trim();
  }
}

export function diskOutputNeedsReset(config: WorkerConfig): boolean {
  if (config.outputDisk === undefined) return false;
  try {
    return readdirSync(config.outputDisk.pool ?? rendererOutputPool).length > 0;
  } catch {
    return true;
  }
}

export class RendererOutputProbeFailed extends Error {}
export class RendererDockerProbeInterrupted extends Error {}
export class DockerCommandExited extends Error {
  constructor(
    message: string,
    readonly stdout: string,
    readonly exitCode: number | null,
  ) {
    super(message);
  }
}

export async function clearRendererOutputAttempt(
  config: WorkerConfig,
  name: string,
  directory: string,
  btrfs: boolean,
): Promise<void> {
  // The cleanup command has no document or source input. It only mounts the
  // exact abandoned attempt with the same mapped UID and runtime restrictions.
  let operation: "cleanup_run" | "cleanup_marker" | "cleanup_remove" =
    "cleanup_run";
  let helperResult: "command_failed" | "invalid_marker" | "complete" =
    "command_failed";
  try {
    try {
      const marker = await runDocker(
        [
          "run",
          "--rm",
          "--name",
          name,
          "--pull",
          "never",
          "--label",
          "latex-renderer.output=disk",
          "--label",
          "latex-renderer.output-cleanup=1",
          ...rendererIsolationArguments(
            config,
            btrfs ? rendererScopedProfile : config.seccompProfile,
          ),
          "--pids-limit",
          "16",
          "--memory",
          "64m",
          "--memory-swap",
          "64m",
          "--mount",
          `type=bind,src=${directory},dst=/work/output,bind-recursive=disabled`,
          "--entrypoint",
          "/usr/bin/perl",
          config.image,
          ...rendererOutputCleanupCommand(),
        ],
        15_000,
        config.outputLockFd,
      );
      operation = "cleanup_marker";
      helperResult =
        marker === rendererOutputTerminator ? "complete" : "invalid_marker";
      if (marker !== rendererOutputTerminator)
        throw new Error("Renderer output cleanup was incomplete");
    } finally {
      await dockerStopVerified(name, true);
    }
    operation = "cleanup_remove";
    if (!removeEmptyOutputDirectory(directory))
      throw new Error("Renderer output directory still contains entries");
  } catch (cause) {
    throw new RendererCleanupDeferred(
      "Renderer output cleanup deferred",
      { cause },
      {
        ...(cause instanceof RendererCleanupDeferred
          ? {}
          : { reason: "output_cleanup", operation }),
        helper: true,
        helperResult,
      },
    );
  }
}

export async function assertRendererAdmission(
  config: WorkerConfig,
): Promise<void> {
  const probeName = "latex-render-output-probe-g0";
  const directory = config.outputDisk
    ? join(config.outputDisk.pool ?? rendererOutputPool, probeName)
    : config.outputMonitored
      ? mkdtempSync(join(config.storageRoot, ".output-probe-"))
      : undefined;
  if (config.outputDisk && directory) {
    const probeConfig = { ...config };
    delete probeConfig.outputVerificationFailed;
    createOutputWorkspace(probeConfig, directory);
  }
  const mount =
    directory === undefined
      ? ["--tmpfs", rendererOutputMount(config)]
      : config.outputMonitored
        ? ["--mount", outputBind(config, directory)]
        : [
            "--label",
            "latex-renderer.output=disk",
            "--label",
            "latex-renderer.output-cleanup=1",
            "--mount",
            outputBind(config, directory),
          ];
  let probe;
  try {
    if (config.outputMonitored && directory) chmodSync(directory, 0o770);
    probe = await runDocker(
      [
        "run",
        "--rm",
        "--name",
        probeName,
        "--pull",
        "never",
        ...rendererIsolationArguments(config),
        "--pids-limit",
        "16",
        "--memory",
        "64m",
        "--memory-swap",
        "64m",
        ...rendererProcessLimits(config.maxOutputBytes),
        ...mount,
        "--entrypoint",
        "/bin/sh",
        config.image,
        ...(config.outputMonitored
          ? [
              "-ec",
              `test -x /opt/renderer/compile.sh; cd /work/output; ${rendererOutputProbeWrite} && printf ready`,
            ]
          : rendererOutputCommand(config, ["/bin/sh", "-c", ":"], true)),
      ],
      15_000,
      config.outputLockFd,
    );
  } catch (error) {
    await dockerStopVerified(probeName, true);
    if (directory) {
      if (config.outputMonitored)
        rmSync(directory, { recursive: true, force: true });
      else removeEmptyOutputDirectory(directory);
    }
    const detail =
      error instanceof Error ? error.message.trim().split("\n")[0] : undefined;
    if (
      error instanceof DockerCommandExited &&
      error.stdout === rendererOutputMountFailure
    )
      throw new RendererOutputProbeFailed(
        "The renderer could not verify its output mount",
        { cause: error },
      );
    throw new RendererDockerProbeInterrupted(
      detail || "Docker interrupted the output probe",
      { cause: error },
    );
  }
  if (directory) {
    await dockerStopVerified(probeName, true);
    if (!removeEmptyOutputDirectory(directory))
      throw new Error("Renderer output probe left files behind");
  }
  if (probe !== (config.outputMonitored ? "ready" : rendererOutputTerminator))
    throw new RendererDockerProbeInterrupted(
      "Renderer output transfer is required for render admission",
    );
}
export function validateDockerMemoryLimits(value: string): void {
  if (value.trim() !== "true true")
    throw new Error(
      "Docker memory and swap limit enforcement is required for render admission",
    );
}
export function validateDockerIsolation(
  options: string,
  apparmorProfile: string | undefined,
  allowRootful: boolean,
): void {
  const rootless = options.includes("rootless");
  if (!rootless && !allowRootful)
    throw new Error(
      "Rootless Docker is required; set ALLOW_ROOTFUL_DOCKER=true only for isolated development",
    );
  if (rootless && apparmorProfile !== undefined)
    throw new Error(
      "AppArmor is unsupported by rootless Docker; unset RENDERER_APPARMOR_PROFILE",
    );
  if (
    !rootless &&
    apparmorProfile !== undefined &&
    !options.includes("apparmor")
  )
    throw new Error("The configured Docker daemon does not support AppArmor");
}
export function runDocker(
  args: readonly string[],
  timeoutMs = 15_000,
  outputLockFd?: number,
): Promise<string> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000)
    throw new Error("Invalid Docker command timeout");
  return withContainerEngine(
    () =>
      new Promise<string>((resolve, reject) => {
        const child = spawnDocker(args, outputLockFd);
        let stdout = "",
          stderr = "";
        let failure: Error | undefined;
        const timer = setTimeout(() => {
          failure = new Error("Docker command timed out");
          child.kill("SIGKILL");
        }, timeoutMs);
        timer.unref();
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          if (stdout.length + chunk.length > 1024 * 1024) {
            failure = new Error("Docker response exceeds limit");
            child.kill("SIGKILL");
          } else stdout += chunk;
        });
        child.stderr.on("data", (chunk: string) => {
          stderr = (stderr + chunk).slice(-8192);
        });
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("close", (code) => {
          clearTimeout(timer);
          if (failure) reject(failure);
          else if (code === 0) resolve(stdout);
          else reject(new DockerCommandExited(stderr, stdout, code));
        });
      }),
  );
}

export type CleanupDetails = {
  reason?:
    | "container_state_unavailable"
    | "container_present"
    | "output_verification"
    | "output_cleanup"
    | "attempt_cleanup";
  operation?:
    | "container_list"
    | "container_stop"
    | "cleanup_run"
    | "cleanup_marker"
    | "cleanup_remove"
    | "workspace_prepare"
    | "workspace_monitor"
    | "mount_check";
  attempts?: number;
  state?: string;
  helper?: boolean;
  helperResult?: "command_failed" | "invalid_marker" | "complete";
  stage?: RendererStageOptions["mode"];
  exitCode?: number;
  timedOut?: boolean;
  transfer?: "complete" | "missing" | "failed";
  causeCode?: string;
  dockerExitCode?: number | null;
};

// Only fixed classifications reach the log. Docker stderr and filesystem
// messages may contain document names, internal paths or credentials.
export class RendererCleanupDeferred extends Error {
  readonly details: CleanupDetails;
  constructor(
    message: string,
    options?: ErrorOptions,
    details: CleanupDetails = {},
  ) {
    super(message, options);
    const cause = options?.cause;
    const code = (cause as NodeJS.ErrnoException | undefined)?.code;
    this.details = {
      ...(cause instanceof RendererCleanupDeferred
        ? cause.details
        : cause instanceof DockerCommandExited
          ? { causeCode: "docker_exit", dockerExitCode: cause.exitCode }
          : cause instanceof Error &&
              cause.message === "Docker command timed out"
            ? { causeCode: "docker_timeout" }
            : typeof code === "string" &&
                [
                  "EIO",
                  "EACCES",
                  "EPERM",
                  "ENOENT",
                  "ENOSPC",
                  "EROFS",
                  "ETIMEDOUT",
                  "EDQUOT",
                  "ENOTEMPTY",
                  "ERR_PROJECT_LIMITS_DELAYED",
                ].includes(code)
              ? { causeCode: code }
              : {}),
      ...details,
    };
  }
}
export class RendererOutputUnavailable extends RendererCleanupDeferred {}

export function readDockerBaseMetadata(
  ref: string,
  digests: string[],
  timeoutMs: number,
) {
  return withContainerEngine(() =>
    readLocalBaseMetadata(ref, digests, {
      env: dockerEnvironment(),
      timeoutMs,
    }),
  );
}

export function dockerEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
  for (const name of [
    "DOCKER_HOST",
    "DOCKER_CONTEXT",
    "DOCKER_TLS_VERIFY",
    "DOCKER_CERT_PATH",
  ] as const) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}
