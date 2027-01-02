import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { assertDistinctFontFaces } from "@latex-renderer/database";
import {
  maxFontTransferBytes,
  planFetchedFont,
  type FetchedFile,
} from "@latex-renderer/database/font-handoff";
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
  const load = format.startsWith("load-");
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
    ...rendererProcessLimits(load ? 32 * MIB : 0),
    ...(load
      ? [
          "--tmpfs",
          `/tmp:rw,noexec,nosuid,nodev,size=128m,nr_inodes=1024,uid=${containerUid},gid=${containerGid}`,
          ...mount(
            fileURLToPath(
              new URL(
                "packages/renderer-core/dist/font-load-probe.js",
                release,
              ),
            ),
            "font-load-probe.js",
          ),
        ]
      : []),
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
    ...(format === "server-icon"
      ? mount(
          fileURLToPath(new URL("deploy/scripts/server-icon.mjs", release)),
          "server-icon.mjs",
        )
      : []),
    ...([
      "zip",
      "reviewed-zip",
      "debian-main",
      "fetched-zip",
      "fetched-deb",
    ].includes(format)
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

type Challenge = (cache: Buffer) => Promise<Buffer>;
type LoadEngine = "lualatex" | "xelatex";

function exchange(
  id: string,
  bytes: Buffer,
  signal: AbortSignal,
  limit: number,
  prefix?: Buffer,
  challenge?: Challenge,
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
    let challenged = false,
      sent = false;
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
      if (!challenge || failed || size < 4) return;
      const length = response.readUInt32BE();
      if (sent) {
        if (size > 4 + length + 32 + maxInspectionResponseBytes) stop();
        return;
      }
      if (!length || length > 32 * MIB || size > 4 + length) return stop();
      if (size !== 4 + length || challenged) return;
      challenged = true;
      void challenge(response.subarray(4, size))
        .then((token) => {
          if (failed || token.length !== 32) return stop();
          sent = true;
          child.stdin.end(token);
        })
        .catch(stop);
    });
    child.once("close", (code, killed) => {
      signal.removeEventListener("abort", stop);
      if (code === 70 && (!challenge || challenged))
        console.warn(
          challenge ? "font-ci probe-exit70" : "font-ci inspect-exit70",
        );
      if (challenge && !sent) {
        // Verification branch only. Never relay child output or arbitrary statuses.
        let stage = "warm-exit";
        if (challenged) stage = "challenge";
        else if (signal.aborted) stage = "warm-abort";
        else if (failed) stage = "warm-io";
        else if (killed) stage = "warm-signal";
        else if (code === 125 || code === 126 || code === 127)
          stage = "warm-launch";
        else if (code === 137) stage = "warm-kill";
        else if (code === 124) stage = "warm-timeout";
        else if (code === 70) stage = "warm-reader";
        else if (code === 65) stage = "warm-invalid";
        else if (code === 0) stage = "warm-short";
        console.warn("font-ci " + stage);
      }
      if (
        failed ||
        killed ||
        signal.aborted ||
        !child.stdin.writableFinished ||
        (challenge && !sent)
      )
        reject(unavailable());
      else if (code === 65)
        reject(
          new AppError("INVALID_FONT", "Invalid or unsupported font", 400),
        );
      else if (code !== 0) reject(unavailable());
      else resolve(response.subarray(0, size));
    });
    if (prefix) child.stdin.write(prefix);
    if (challenge) child.stdin.write(bytes);
    else child.stdin.end(bytes);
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

export async function inspectServerIcon(
  config: InspectionConfig,
  input: Buffer,
  signal: AbortSignal,
  journal: Journal,
) {
  const limit = 3 * (32 ** 2 + 180 ** 2);
  if (!input.length || input.length > 45056) throw unavailable();
  return runInspection(config, input, signal, journal, {
    format: "server-icon",
    limit,
    verify: (_, response) => {
      if (response.length !== limit) throw unavailable();
      return response;
    },
  });
}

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

// Only the load probe has a two-part input. The host holds the opaque cache
// through the switch and never evaluates or installs its contents.
export async function loadFontIsolated(
  config: InspectionConfig,
  filename: string,
  input: Buffer,
  signal: AbortSignal,
  journal: Journal,
  challenge: Challenge,
  engine: LoadEngine = "lualatex",
) {
  const [result] = await loadFontsIsolated(
    config,
    [{ filename, bytes: input }],
    signal,
    journal,
    challenge,
    engine,
  );
  if (!result) throw unavailable();
  return result;
}

export async function loadFontsIsolated(
  config: InspectionConfig,
  files: readonly { filename: string; bytes: Buffer }[],
  signal: AbortSignal,
  journal: Journal,
  challenge: Challenge,
  engine: LoadEngine = "lualatex",
  family = false,
) {
  signal.throwIfAborted();
  const xe = engine === "xelatex";
  if (
    !["lualatex", "xelatex"].includes(engine) ||
    !files.length ||
    files.length > (family ? 64 : 16)
  )
    throw unavailable();
  let total = 0;
  const plan = files.map(({ filename, bytes }) => {
    const format = fontInputFormat(filename, bytes);
    if (xe && format === "ttc") throw unavailable();
    const offset = total;
    total += bytes.length;
    if (
      bytes.length > maxFontTransferBytes ||
      total > (family ? 2 : 1) * maxFontTransferBytes
    )
      throw unavailable();
    return {
      filename,
      format,
      offset,
      size: bytes.length,
      hash: createHash("sha256").update(bytes).digest(),
    };
  });
  const batch = plan.length > 1;
  const xeNames = xe
    ? plan.map(({ hash, format }) => `lr${hash.toString("hex")}.${format}`)
    : [];
  // The reader receives only validated formats and decimal slice lengths.
  const description = plan
    .map(({ format, size }) => (batch ? `${format}:${size}` : format))
    .join(",");
  let token: Buffer | undefined;
  let cacheHash: Buffer | undefined;
  return runInspection(
    config,
    files.map((file) => file.bytes),
    signal,
    journal,
    {
      format:
        "load-" +
        (family ? "family-" : "") +
        (xe ? "xelatex-" : "") +
        description,
      limit: 4 + 32 * MIB + 32 + maxInspectionResponseBytes,
      async challenge(cache) {
        // Each opaque group must belong to this exact output, in order.
        if (xe) {
          // One private Fontconfig directory cache for this exact selection.
          const prefix = Buffer.concat([
            Buffer.from("xelatex-fc-v1\n"),
            ...plan.map(({ hash }) => hash),
          ]);
          const data = cache.subarray(prefix.length);
          if (
            !cache.subarray(0, prefix.length).equals(prefix) ||
            !xeNames.every((name) => data.includes(name + "\0"))
          )
            throw unavailable();
        } else if (batch) {
          let offset = 0;
          for (const { hash } of plan) {
            if (!cache.subarray(offset, offset + 32).equals(hash))
              throw unavailable();
            const length = cache.readUInt32BE(offset + 32);
            offset += 36 + length;
            if (!length || offset > cache.length) throw unavailable();
          }
          if (offset !== cache.length) throw unavailable();
        }
        cacheHash = createHash("sha256").update(cache).digest();
        token = await challenge(cache);
        return token;
      },
      verify(bytes, response) {
        const start = 4 + response.readUInt32BE();
        const cache = response.subarray(4, start);
        const frame = response.subarray(start + 32);
        const receipt = createHash("sha256");
        if (xe) {
          receipt.update("xelatex-xdv7\0");
          for (const name of xeNames) receipt.update(`/tmp/fonts/${name}#0\n`);
        }
        if (
          !token ||
          frame.length > maxInspectionResponseBytes ||
          !cacheHash?.equals(createHash("sha256").update(cache).digest()) ||
          !receipt
            .update(token)
            .update(cache)
            .update(frame)
            .digest()
            .equals(response.subarray(start, start + 32))
        )
          throw unavailable();
        let cursor = 0,
          faces = 0;
        const results = plan.map(({ filename, offset, size }, index) => {
          const end =
            index === plan.length - 1
              ? frame.length
              : frame.indexOf(10, cursor);
          if (end <= cursor) throw unavailable();
          const result = verifyFontInspection(
            filename,
            bytes.subarray(offset, offset + size),
            frame.subarray(cursor, end),
          );
          if (
            xe &&
            (result.inspection.faces.length !== 1 ||
              !result.engines?.includes(engine))
          )
            throw unavailable();
          cursor = end + 1;
          faces += result.inspection.faces.length;
          if (faces > (family ? plan.length * 32 : 32)) throw unavailable();
          return result;
        });
        assertDistinctFontFaces(results.map((result) => result.inspection));
        return results;
      },
    },
  );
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
  const plan = prepareFontSupply(supply, input);
  return runInspection(config, input, signal, journal, {
    ...plan,
    // Preserve the exact reader receipt and frame across the service boundary.
    verify(bytes, response) {
      return { ...plan.verify(bytes, response), response };
    },
  });
}

export async function inspectFontArchiveIsolated(
  config: InspectionConfig,
  supply: FontSupplyInput,
  input: Buffer,
  signal: AbortSignal,
  journal?: Journal,
) {
  signal.throwIfAborted();
  const plan = prepareFontArchive(supply, input);
  return runInspection(config, input, signal, journal, {
    ...plan,
    verify(bytes, response) {
      const verified = plan.verify(bytes, response);
      // Preserve only the single-member wire evidence. Release a manual
      // batch's full reader buffer as soon as verification completes.
      return { ...verified, ...(plan.format !== "zip" && { response }) };
    },
  });
}

// After Worker admission, return the bounded frame to the operation owner.
// The owner verifies it against its private copy of the provider artifact.
export async function inspectFetchedFontIsolated(
  config: InspectionConfig,
  file: FetchedFile,
  input: Buffer,
  signal: AbortSignal,
  journal?: Journal,
) {
  signal.throwIfAborted();
  const plan = planFetchedFont(file);
  return runInspection(config, input, signal, journal, {
    ...plan,
    verify: (_bytes, response) => response,
  });
}

// Worker only, after normal Runtime and resource admission. No API-side
// Docker access. A successful result owns the exact bytes it describes.
async function runInspection<T>(
  config: InspectionConfig,
  input: Buffer | readonly Buffer[],
  signal: AbortSignal,
  journal: Journal | undefined,
  {
    format,
    limit,
    verify,
    checkInput,
    prefix,
    challenge,
  }: {
    format: string;
    limit: number;
    prefix?: Buffer;
    challenge?: Challenge;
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
  const size = Buffer.isBuffer(input)
    ? input.length
    : input.reduce((sum, file) => sum + file.length, 0);
  const args = createArguments(config, label, format, size, timeout);
  const deadline = performance.now() + timeout;
  const active = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  const remaining = () => {
    active.throwIfAborted();
    const ms = Math.floor(deadline - performance.now());
    if (ms < 1) throw unavailable();
    return Math.min(ms, 5000);
  };
  let phase = "input";
  busy = true;
  try {
    const bytes = Buffer.isBuffer(input)
      ? Buffer.from(input)
      : Buffer.concat(input);
    checkInput?.(bytes);
    phase = "engine";
    await assertEngine(remaining());
    phase = "record";
    await journal?.record(attempt);
    let id: string | undefined;
    let response: Buffer;
    phase = "create";
    const createTimeout = remaining();
    try {
      const created = (await runDocker(args, createTimeout)).trim();
      if (!/^[a-f0-9]{64}$/.test(created)) throw unavailable();
      id = created;
      phase = "exchange";
      remaining();
      response = await exchange(id, bytes, active, limit, prefix, challenge);
    } catch (error) {
      // Cleanup can replace the original error. Preserve both stages.
      console.warn("font-ci " + phase);
      throw error;
    } finally {
      phase = "cleanup";
      await cleanup(id, label);
      phase = "clear";
      await journal?.clear();
      phase = "";
    }
    phase = "deadline";
    remaining();
    phase = "verify";
    const verified = verify(bytes, response);
    phase = "deadline";
    remaining();
    return verified;
  } catch (error) {
    if (phase) console.warn("font-ci " + phase);
    signal.throwIfAborted();
    if (error instanceof AppError && error.code === "INVALID_FONT") throw error;
    throw unavailable();
  } finally {
    busy = false;
  }
}
