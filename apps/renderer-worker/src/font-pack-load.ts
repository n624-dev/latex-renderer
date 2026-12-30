import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { fontEngines } from "@latex-renderer/contracts";
import {
  fontBlobSchema,
  fontInspectionSchema,
  type FontInspection,
  type FontPackOperation,
} from "@latex-renderer/contracts/font-supply";
import { assertDistinctFontFaces } from "@latex-renderer/database";
import {
  maxFontTransferBytes,
  unavailable,
} from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import { rendererRuntimeDigest, type WorkerConfig } from "./config.js";
import { loadFontsIsolated } from "./font-inspection.js";
import { fontLeaseId, withFontLease } from "./font-recovery.js";
import {
  requireCommittedFontRuntime,
  runtimeGeneration,
} from "./font-update.js";

interface Target {
  runtimeDigest: string;
  engine: "lualatex" | "xelatex";
  recipeSha256: string;
  challenge?: string;
}

// Structural match for FontPackPreparation.generateAndLoad. The Worker has
// no dependency on renderer-core and receives no registration identifiers.
interface Input extends Target {
  inputSha256: string;
  fonts: { inspection: FontInspection; bytes: Buffer }[];
}

export interface FontPackLoadClaim extends Target {
  operationId: string;
  targetId: number;
  revision: number;
  workerId: string;
  leaseId: string;
  expiresAt: number;
  inspections: readonly FontInspection[];
}

function requireLoad(ok: unknown): asserts ok {
  if (!ok) throw unavailable();
}

function selection(input: Input, claim: FontPackLoadClaim) {
  const { runtimeDigest, engine, recipeSha256, challenge, inspections } = claim;
  requireLoad(
    input.runtimeDigest === runtimeDigest &&
      input.engine === engine &&
      input.recipeSha256 === recipeSha256 &&
      input.challenge === challenge &&
      Array.isArray(input.fonts) &&
      input.fonts.length === inspections.length,
  );
  const files = inspections.map((expected, index) => {
    const file = input.fonts[index];
    requireLoad(file && isDeepStrictEqual(file.inspection, expected));
    const inspection = fontInspectionSchema.parse(expected);
    requireLoad(inspection.unpack === null);
    return file.bytes;
  });
  // Preserve B14's serialization order, including the optional caller nonce.
  const inputSha256 = sha256Hex(
    JSON.stringify({
      runtimeDigest,
      engine,
      recipeSha256,
      inspections: input.fonts.map((file) => file.inspection),
      challenge,
    }),
  );
  requireLoad(input.inputSha256 === inputSha256);
  return { files, inputSha256 };
}

// Construct once inside withFontLease after resource and Runtime admission.
// current() independently checks live authorization and Worker health.
export function fontPackLoadUnderLease(
  config: WorkerConfig,
  journal: Parameters<typeof fontLeaseId>[1],
  approved: FontPackLoadClaim,
  current: () => FontPackLoadClaim | undefined,
  revoked: AbortSignal,
) {
  requireLoad(
    Array.isArray(approved.inspections) &&
      approved.inspections.length > 0 &&
      approved.inspections.length <= 16,
  );
  const claim = structuredClone(approved);
  const {
    operationId,
    targetId,
    revision,
    workerId,
    leaseId,
    expiresAt,
    recipeSha256,
    inspections,
    challenge,
  } = claim;
  requireLoad(
    typeof operationId === "string" &&
      /^updop_[A-Za-z0-9_-]{1,80}$/.test(operationId) &&
      Number.isSafeInteger(targetId) &&
      targetId > 0 &&
      Number.isSafeInteger(revision) &&
      revision >= 0 &&
      fontBlobSchema.shape.sha256.safeParse(recipeSha256).success &&
      (challenge === undefined ||
        (typeof challenge === "string" &&
          challenge.length > 0 &&
          challenge.length <= 256)),
  );
  const load = bindFontLoad(config, journal, claim, current, revoked);
  return async (input: Input, caller: AbortSignal) => {
    const signal = load.begin(caller);
    const { files, inputSha256 } = selection(input, claim);
    validateLoadOutputs(inspections, claim.engine);
    const result = await load.probe(
      signal,
      inspections,
      files,
      "font-pack-load-v1",
      [
        operationId,
        targetId,
        revision,
        workerId,
        leaseId,
        expiresAt,
        inputSha256,
      ],
    );
    return { ...result, inputSha256 };
  };
}

// Offline only. B3 owns the storage lock during inspection. Acquire a new
// lease for the checked batch and release it before returning any cache.
export function officialPackLoader(
  config: WorkerConfig,
  approved: FontPackOperation,
  current: () => FontPackOperation | undefined,
  revoked: AbortSignal,
) {
  const grant = structuredClone(approved);
  const { challenge } = grant;
  requireLoad(
    typeof challenge === "string" &&
      challenge.length > 0 &&
      challenge.length <= 256,
  );
  const approval = loadApproval(config, grant, current, revoked);
  const signal = approval.active;
  const live = () => approval.check(signal);
  let used = false;
  async function load(
    operation: FontPackOperation,
    inspections: readonly FontInspection[],
    input: Input,
    caller: AbortSignal,
    check: () => void,
  ) {
    requireLoad(!used && isDeepStrictEqual(operation, grant));
    used = true;
    check();
    const batch = structuredClone(inspections);
    let result:
      | Awaited<ReturnType<ReturnType<typeof fontPackLoadUnderLease>>>
      | undefined;
    await withFontLease(config, async (journal) => {
      const leaseId = fontLeaseId(config, journal);
      requireLoad(leaseId);
      const claim = { ...grant, leaseId, inspections: batch };
      const generate = fontPackLoadUnderLease(
        config,
        journal,
        claim,
        () => {
          check();
          return { ...live(), leaseId, inspections: batch };
        },
        signal,
      );
      result = await generate(input, caller);
    });
    check();
    requireLoad(result);
    return result;
  }
  return { storageRoot: config.storageRoot, signal, current: live, load };
}

type Output = Pick<FontInspection, "filename" | "output" | "faces">;

interface LoadLease {
  workerId: string;
  leaseId: string;
  expiresAt: number;
  runtimeDigest: string;
  engine: Target["engine"];
}

// Apply the same bounds before copying pack inputs or reading stored outputs.
export function validateLoadOutputs(
  inspections: readonly Output[],
  engine: LoadLease["engine"],
) {
  requireLoad(inspections.length > 0 && inspections.length <= 16);
  let total = 0,
    faces = 0;
  const outputs = new Set<string>();
  for (const inspection of inspections) {
    const { filename, output } = inspection;
    total += output.size;
    faces += inspection.faces.length;
    requireLoad(
      total <= maxFontTransferBytes &&
        faces <= 32 &&
        !outputs.has(output.sha256) &&
        fontEngines(inspection.faces)?.includes(engine) &&
        !(
          engine === "xelatex" &&
          (/\.ttc$/i.test(filename) || inspection.faces.length !== 1)
        ),
    );
    outputs.add(output.sha256);
  }
  assertDistinctFontFaces(inspections);
}

// Pin the same Runtime and time bounds through retrieval, B3 and the load.
function loadApproval<T extends Omit<LoadLease, "leaseId">>(
  config: WorkerConfig,
  claim: T,
  current: () => T | undefined,
  revoked: AbortSignal,
) {
  const started = Date.now();
  const startTime = performance.now();
  revoked.throwIfAborted();
  const { workerId, expiresAt, runtimeDigest, engine } = claim;
  requireLoad(
    workerId.trim() &&
      Number.isSafeInteger(expiresAt) &&
      expiresAt > started &&
      rendererRuntimeDigest(runtimeDigest) === runtimeDigest &&
      ["lualatex", "xelatex"].includes(engine),
  );
  let timeout = Math.min(300_000, expiresAt - started);
  const expiry = AbortSignal.timeout(timeout);
  const generation = runtimeGeneration(config);
  const { storageRoot } = config;
  const check = (signal: AbortSignal) => {
    signal.throwIfAborted();
    const owner = current();
    requireLoad(owner && isDeepStrictEqual(owner, claim));
    const now = Date.now();
    requireLoad(
      config.workerId === workerId &&
        config.storageRoot === storageRoot &&
        config.image === runtimeDigest &&
        runtimeGeneration(config) === generation &&
        now >= started &&
        now < started + timeout &&
        performance.now() < startTime + timeout,
    );
    signal.throwIfAborted();
    return owner;
  };
  const active = AbortSignal.any([revoked, expiry]);
  function shorten(deadline: number) {
    requireLoad(Number.isSafeInteger(deadline) && deadline <= expiresAt);
    timeout = Math.min(timeout, deadline - started);
  }
  return { check, active, shorten };
}

// Shared host side of the two-frame B16 exchange. Keep the two approvals
// and their challenge domains separate.
export function bindFontLoad<T extends LoadLease>(
  config: WorkerConfig,
  journal: Parameters<typeof fontLeaseId>[1],
  claim: T,
  current: () => T | undefined,
  revoked: AbortSignal,
) {
  const { leaseId, expiresAt, runtimeDigest, engine } = claim;
  requireLoad(leaseId.trim());
  const approval = loadApproval(config, claim, current, revoked);
  const { active } = approval;
  function check(signal: AbortSignal) {
    approval.check(signal);
    requireLoad(fontLeaseId(config, journal) === leaseId);
  }
  check(active);
  let used = false;
  let running: AbortSignal | undefined;
  function begin(caller: AbortSignal, deadline = expiresAt) {
    requireLoad(!used);
    used = true;
    approval.shorten(deadline);
    running = AbortSignal.any([caller, active]);
    check(running);
    return running;
  }
  async function probe(
    signal: AbortSignal,
    inspections: readonly Output[],
    inputs: readonly Buffer[],
    domain: "font-pack-load-v1" | "font-preparation-load-v1",
    binding: readonly unknown[],
    recheck?: () => Promise<void>,
  ) {
    requireLoad(signal === running && inputs.length === inspections.length);
    running = undefined;
    const files = inspections.map(({ filename, output }, index) => {
      const input = inputs[index];
      requireLoad(Buffer.isBuffer(input) && input.length === output.size);
      const bytes = Buffer.from(input);
      requireLoad(sha256Hex(bytes) === output.sha256);
      return { filename, bytes };
    });
    check(signal);
    await requireCommittedFontRuntime(config, runtimeDigest);
    await recheck?.();
    check(signal);
    // The reader owns the first frame until its receipt and cleanup succeed.
    let warmed: { bytes: Buffer; sha256: string } | undefined;
    let pending: Promise<void> | undefined;
    const results = await loadFontsIsolated(
      config,
      files,
      signal,
      journal,
      async (bytes) => {
        check(signal);
        pending = recheck?.();
        await pending;
        check(signal);
        requireLoad(
          !warmed &&
            Buffer.isBuffer(bytes) &&
            fontBlobSchema.shape.size.safeParse(bytes.length).success,
        );
        const sha256 = sha256Hex(bytes);
        warmed = { bytes, sha256 };
        const token = createHash("sha256")
          .update(domain + "\0")
          .update(randomBytes(32))
          .update(JSON.stringify([...binding, sha256, bytes.length]))
          .digest();
        check(signal);
        return token;
      },
      engine,
    ).finally(async () => {
      // Cancellation can close the reader while the store is still checking.
      await pending;
    });
    check(signal);
    requireLoad(warmed && results.length === inspections.length);
    const loaded = inspections.flatMap((expected, index) => {
      const observed = results[index]?.inspection;
      requireLoad(
        observed &&
          (domain === "font-pack-load-v1"
            ? isDeepStrictEqual(observed, expected)
            : observed.filename === expected.filename &&
              isDeepStrictEqual(observed.output, expected.output) &&
              isDeepStrictEqual(observed.faces, expected.faces)),
      );
      return observed.faces.map(({ index: faceIndex }) => ({
        sha256: observed.output.sha256,
        faceIndex,
      }));
    });
    await recheck?.();
    const bytes = Buffer.alloc(warmed.bytes.length);
    bytes.set(warmed.bytes);
    requireLoad(sha256Hex(bytes) === warmed.sha256);
    check(signal);
    return {
      runtimeDigest,
      engine,
      loaded,
      bytes,
      cache: { sha256: warmed.sha256, size: bytes.length },
    };
  }
  return { begin, check, probe, active };
}
