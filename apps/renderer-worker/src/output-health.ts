import type { WorkerConfig } from "./config.js";
import {
  rendererOutputFilesystem,
  type RendererOutputState,
} from "../../../deploy/scripts/renderer-output-settings.mjs";
import {
  assertRendererOutputDisk,
  outputLimitDelayMs,
  readOutputLimits,
} from "./renderer-output.js";

export function workerOutputHealth(
  config: Pick<
    WorkerConfig,
    | "image"
    | "storageRoot"
    | "outputState"
    | "outputDisk"
    | "outputMonitored"
    | "diagnostic"
  > &
    Partial<
      Pick<
        WorkerConfig,
        "maxOutputBytes" | "maxOutputFileCount" | "seccompProfile"
      >
    >,
) {
  const prepared = config.outputState;
  const disk = config.outputDisk;
  let probe:
    | { image: string; backend: string | undefined; error?: string; at: string }
    | undefined;
  let lastFailure: string | undefined;
  let lastLimits:
    | { flags: ReturnType<typeof assertRendererOutputDisk>; at: number }
    | undefined;
  let rejectedMount:
    { image: string; reason: string; retryAt: number; at: string } | undefined;

  const selection = (): RendererOutputState | undefined => {
    if (!prepared || !disk) return prepared;
    if (
      rejectedMount &&
      (rejectedMount.image !== config.image ||
        Date.now() >= rejectedMount.retryAt)
    )
      rejectedMount = undefined;
    let reason = rejectedMount?.reason;
    if (reason === undefined) {
      try {
        const limits = {
          maxOutputBytes: config.maxOutputBytes ?? 0,
          maxOutputFileCount: config.maxOutputFileCount ?? 0,
          seccompProfile: config.seccompProfile ?? "",
        };
        let flags = readOutputLimits(disk, limits);
        if (flags) lastLimits = { flags, at: performance.now() };
        else if (
          lastLimits &&
          performance.now() - lastLimits.at < outputLimitDelayMs
        )
          flags = lastLimits.flags;
        else flags = assertRendererOutputDisk(disk, limits);
        lastFailure = undefined;
        return { ...prepared, ...flags };
      } catch (error) {
        lastLimits = undefined;
        reason =
          error instanceof Error
            ? error.message
            : "Output storage could not be verified";
        if (probe?.backend === prepared.backend) probe = undefined;
        if (reason !== lastFailure)
          config.diagnostic?.({
            event: "renderer_worker.output_limits_lost",
            message: reason,
          });
        lastFailure = reason;
      }
    }
    const auto = prepared.configuredMode === "auto";
    return {
      ...prepared,
      backend: auto ? "monitored" : "unavailable",
      ...(auto && { filesystem: rendererOutputFilesystem(config.storageRoot) }),
      byteLimitScope: null,
      fileCountLimitScope: null,
      storageByteLimit: null,
      storageObjectLimit: null,
      accounting: null,
      byteLimitEffective: false,
      fileCountLimitEffective: false,
      limitWarning: null,
      fallbackReason: reason,
      reasonCode: "limits-lost",
      lastVerification: {
        result: "failed",
        at: rejectedMount?.at ?? new Date().toISOString(),
        source: "worker",
      },
    };
  };

  return {
    read(): RendererOutputState | undefined {
      const state = selection();
      if (!state || state.backend === "unavailable") return state;
      const current =
        probe?.image === config.image && probe.backend === state.backend
          ? probe
          : undefined;
      const verified = current !== undefined && current.error === undefined;
      const diskVerified =
        verified && disk !== undefined && state.backend === prepared?.backend;
      const byteLimitEffective =
        (verified && state.backend === "tmpfs") ||
        (diskVerified && state.byteLimitEffective === true);
      const fileCountLimitEffective =
        (verified && state.backend === "tmpfs") ||
        (diskVerified && state.fileCountLimitEffective === true);
      const failed =
        current?.error !== undefined ||
        (state.reasonCode === "limits-lost" && !verified);
      return {
        ...state,
        ...(state.backend === "monitored" &&
          failed && { backend: "unavailable" }),
        byteLimitEffective,
        fileCountLimitEffective,
        lastVerification: {
          result: failed
            ? "failed"
            : byteLimitEffective || fileCountLimitEffective
              ? "verified"
              : verified
                ? "monitoring"
                : "pending",
          at:
            verified && disk && state.backend === prepared?.backend
              ? new Date().toISOString()
              : (current?.at ?? state.lastVerification?.at ?? null),
          source: "worker",
        },
        ...(current?.error !== undefined && {
          reasonCode: "probe-failed",
          fallbackReason: current.error,
        }),
      };
    },
    select() {
      const selected = selection()?.backend;
      if (disk) {
        if (selected === prepared?.backend) config.outputDisk = disk;
        else delete config.outputDisk;
        if (selected === "monitored") config.outputMonitored = true;
        else delete config.outputMonitored;
      }
      return selected;
    },
    recordProbe(error?: string, backend = selection()?.backend) {
      probe = {
        image: config.image,
        backend,
        ...(error === undefined
          ? {}
          : { error: error.split("\n")[0]?.slice(0, 240) ?? "" }),
        at: new Date().toISOString(),
      };
    },
    retryMountAt(image: string, retryAt: number) {
      if (rejectedMount?.image === image) rejectedMount.retryAt = retryAt;
    },
    rejectMount(image: string, reason: string, retryAt = Infinity) {
      probe = undefined;
      rejectedMount = { image, reason, retryAt, at: new Date().toISOString() };
      config.diagnostic?.({
        event: "renderer_worker.output_limits_lost",
        message: reason,
      });
    },
  };
}
