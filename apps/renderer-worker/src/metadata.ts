import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Readable } from "node:stream";
import {
  recorderResourcesSchema,
  rendererPhaseSchema,
  workCacheFallbackReasonSchema,
  type RendererStageTelemetry,
} from "@latex-renderer/contracts";
import { parseCompileLog, parseRecorder } from "@latex-renderer/log-parser";

export function observeRendererTelemetry(stdout: Readable) {
  // Keep enough room for one bounded recorder block and phase samples.
  const limit = 64 * 1024;
  let output = "";
  stdout.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk.slice(0, limit - output.length);
  });
  return (): RendererStageTelemetry => {
    const telemetry: RendererStageTelemetry = { runtimePhaseSeconds: {} };
    const resources: unknown[] = [];
    // Ignore an unterminated line when a render exits or reaches the limit.
    for (const line of output.split("\n").slice(0, -1)) {
      if (line.startsWith("RENDERER_RESOURCE\t") && resources.length < 96) {
        const [, scope, path, packageId, texLiveRevision] = line.split("\t");
        resources.push({
          scope,
          path,
          state: "read",
          inventory:
            scope === "source"
              ? null
              : packageId === undefined
                ? { state: "unknown" }
                : { state: "installed", packageId, texLiveRevision },
        });
        continue;
      }
      const resourceEnd = /^RENDERER_RESOURCES_END truncated=([01])$/.exec(
        line,
      );
      if (resourceEnd) {
        const parsed = recorderResourcesSchema.safeParse({
          evidence: "tex_recorder_final_pass",
          truncated: resourceEnd[1] === "1",
          items: resources,
        });
        if (parsed.success) telemetry.recorderResources = parsed.data;
        continue;
      }
      const timing =
        /^RENDERER_METRIC stage=([a-z_]+) elapsed_seconds=(\d+)$/.exec(line);
      if (timing) {
        const phase = rendererPhaseSchema.safeParse(timing[1]);
        const seconds = Number(timing[2]);
        if (phase.success && Number.isSafeInteger(seconds))
          telemetry.runtimePhaseSeconds[phase.data] = seconds;
        continue;
      }
      const boundary =
        /^RENDERER_BOUNDARY stage=([a-z_]+) epoch_seconds=(\d+) memory_peak_bytes=(\d+|unknown) oom_kill=(\d+|unknown) cpu_usage_usec=(\d+|unknown) io_read_write_bytes=(\d+:\d+|unknown) sampled_temporary_bytes=(\d+|unknown) sampled_memory_anon_file_shmem_bytes=(\d+:\d+:\d+|unknown)$/.exec(
          line,
        );
      if (boundary) {
        const [, stage, epoch, peak, oom, cpu, io, temporary, parts] = boundary;
        const phase = rendererPhaseSchema.safeParse(stage);
        const sampledAtEpochSeconds = observedInteger(epoch);
        if (!phase.success || sampledAtEpochSeconds === null) continue;
        const [read, write] = io?.split(":") ?? [];
        const [anon, file, shmem] = parts?.split(":") ?? [];
        (telemetry.runtimeBoundarySamples ??= {})[phase.data] = {
          sampledAtEpochSeconds,
          memoryPeakBytes: observedInteger(peak),
          oomKills: observedInteger(oom),
          cpuUsageUs: observedInteger(cpu),
          ioReadBytes: observedInteger(read),
          ioWriteBytes: observedInteger(write),
          temporaryAllocatedBytes: observedInteger(temporary),
          memoryAnonBytes: observedInteger(anon),
          memoryFileBytes: observedInteger(file),
          memoryShmemBytes: observedInteger(shmem),
        };
        continue;
      }
      const fallback = /^RENDERER_CACHE_FALLBACK reason=([a-z_]+)$/.exec(line);
      if (fallback) {
        const reason = workCacheFallbackReasonSchema.safeParse(fallback[1]);
        if (reason.success) telemetry.workCacheFallbackReason = reason.data;
      }
    }
    return telemetry;
  };
}

function observedInteger(value: string | undefined) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export async function generateMetadata(
  directory: string,
  exitCode: number,
  maxInputBytes: number,
  entrypoint = "main.tex",
  fallbackMessage?: string,
): Promise<void> {
  const filename = basename(entrypoint);
  if (!/\.[tT][eE][xX]$/.test(filename))
    throw new Error("Renderer entrypoint is invalid for metadata");
  const recorderName = filename.replace(/\.[tT][eE][xX]$/, ".fls");
  // An externally stopped container may never execute its EXIT log publisher.
  // Preserve host-classified failure diagnostics without replacing a real log.
  if (fallbackMessage !== undefined) {
    try {
      await writeFile(join(directory, "compile.log"), `${fallbackMessage}\n`, {
        flag: "wx",
        mode: 0o660,
      });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
  }
  const log = await readBoundedText(
    join(directory, "compile.log"),
    maxInputBytes,
    "Renderer did not produce a compile log",
  );
  await writeFile(
    join(directory, "errors.json"),
    JSON.stringify(
      parseCompileLog(log, exitCode, entrypoint, fallbackMessage),
      null,
      2,
    ),
    { mode: 0o660 },
  );
  const recorder = await readBoundedText(
    join(directory, recorderName),
    maxInputBytes,
    "",
  );
  await writeFile(
    join(directory, "dependencies.json"),
    JSON.stringify(parseRecorder(recorder), null, 2),
    { mode: 0o660 },
  );
}

export async function readBoundedText(
  path: string,
  maxBytes: number,
  fallback: string,
): Promise<string> {
  let handle;
  try {
    handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1)
      throw new Error("Renderer metadata input is not a regular file");
    if (info.size > maxBytes)
      throw new Error("Renderer metadata input exceeds limit");
    const buffer = Buffer.alloc(info.size),
      result = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, result.bytesRead).toString("utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return fallback;
    throw error;
  } finally {
    await handle?.close();
  }
}
function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}
