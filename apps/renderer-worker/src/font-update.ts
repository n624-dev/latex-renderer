import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { fontEngines } from "@latex-renderer/contracts";
import {
  fontInspectionSchema,
  type FontDispatch,
} from "@latex-renderer/contracts/font-supply";
import {
  assertDistinctFontFaces,
  FontUpdates,
  type FontUpdateWorker,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  fontSwitchHeader,
  fontSwitchRegistrations,
  matchesStoredFaces,
  unavailable,
  type FontSwitchSelection,
} from "@latex-renderer/database/font-handoff";
import { nowIso, sha256Hex } from "@latex-renderer/shared";
import { rendererRuntimeDigest, type WorkerConfig } from "./config.js";
import { loadFontIsolated, loadFontsIsolated } from "./font-inspection.js";
import { fontLeaseId } from "./font-recovery.js";
import { hasCommittedRuntime } from "./preview-runtime-policy.js";

export interface FontSwitchAdmission {
  selection: FontSwitchSelection;
  workerId?: string;
  // Independent, synchronous authorization for this exact font operation.
  authorized: (selection: Readonly<FontSwitchSelection>) => boolean;
}

export type OwnedFontSwitch = Omit<FontSwitchAdmission, "authorized"> & {
  // Checks both the operation under the Worker share and live authorization.
  checkOwnership: () => void;
};

function requireCurrent(value: unknown): asserts value {
  if (!value) throw unavailable();
}

// Reject a pending activation and fence replacement of either trusted file
// across the final synchronous transaction, including an image change back.
export function runtimeGeneration(
  config: Pick<
    WorkerConfig,
    | "rendererEnvironmentFile"
    | "imageManagerStatePath"
    | "runtimeActivationJournal"
  >,
  previous?: string,
  step?: (reason: string) => void,
) {
  const {
    rendererEnvironmentFile,
    imageManagerStatePath,
    runtimeActivationJournal,
  } = config;
  requireCurrent(
    rendererEnvironmentFile &&
      imageManagerStatePath &&
      runtimeActivationJournal,
  );
  const before = step && previous?.split(",");
  let change: string | undefined;
  let reason = "ready-runtime-journal-stat";
  try {
    const journal = lstatSync(runtimeActivationJournal, {
      throwIfNoEntry: false,
    });
    reason = "ready-runtime-journal-present";
    requireCurrent(!journal);
    const files = [rendererEnvironmentFile, imageManagerStatePath].map(
      (path, index) => {
        const name = index === 0 ? "env" : "state";
        reason = `ready-runtime-${name}-stat`;
        const stat = lstatSync(path, { bigint: true });
        requireCurrent(stat.isFile());
        const identity = [stat.dev, stat.ino].join("/") + "/";
        const file = identity + String(stat.ctimeNs);
        const old = before?.[index];
        if (!change && old && old !== file) {
          change = `ready-runtime-${name}-${old.startsWith(identity) ? "ctime" : "replaced"}`;
        }
        return file;
      },
    );
    if (change) step?.(change);
    return files.join(",");
  } catch (error) {
    step?.(reason);
    throw error;
  }
}

export async function requireCommittedFontRuntime(
  config: WorkerConfig,
  runtimeDigest: string,
) {
  const { rendererEnvironmentFile } = config;
  requireCurrent(
    rendererEnvironmentFile &&
      (await hasCommittedRuntime(config)) &&
      parseEnv(await readFile(rendererEnvironmentFile, "utf8"))
        .RENDERER_IMAGE === runtimeDigest,
  );
}

// Called only inside the B3 attempt, while its storage, Runtime and engine
// leases are held. Nothing read from the slot can grant a switch.
export async function switchUnderFontLease(
  db: RendererDatabase,
  config: WorkerConfig,
  admission: OwnedFontSwitch,
  request: FontDispatch,
  files: readonly Buffer[],
  journal: Parameters<typeof loadFontIsolated>[4],
  signal: AbortSignal,
  {
    active,
    checkClaim,
    recheckTransfer,
  }: {
    active: () => Promise<void>;
    checkClaim: () => void;
    recheckTransfer: () => Promise<void>;
  },
) {
  const { selection, checkOwnership } = admission;
  const { id, revision, owner, engine, runtimeDigest } = selection;
  const { workerId, storageRoot, rendererEnvironmentFile } = config;
  const members = fontSwitchRegistrations(selection);
  requireCurrent(
    request.files.length === members.length &&
      files.length === members.length &&
      (engine === "lualatex" || engine === "xelatex") &&
      rendererEnvironmentFile &&
      rendererRuntimeDigest(runtimeDigest) === runtimeDigest &&
      config.image === runtimeDigest,
  );
  const transfer = createHash("sha256").update(fontSwitchHeader(selection));
  for (const bytes of files) transfer.update(bytes);
  requireCurrent(transfer.digest("hex") === request.transfer);
  const generation = runtimeGeneration(config);
  const started = Date.now();
  const deadline = performance.now() + request.expires - started;
  const stop = new AbortController();
  const running = AbortSignal.any([signal, stop.signal]);
  const leaseId = fontLeaseId(config, journal);
  requireCurrent(leaseId);
  // Read the complete order, including unusable or missing members. Filtering
  // those out could let a prefix appear to be the entire operation.
  const rows = db.raw.prepare(
    `SELECT r.position,r.font_id,f.owner_user_id,f.scope,f.state,f.filename,f.sha256,f.size,f.faces_json,
              s.stage_prepared,s.stage_expires_at
       FROM font_update_registrations r LEFT JOIN font_versions f ON f.id=r.font_id
       LEFT JOIN font_update_staging s ON s.font_id=r.font_id AND s.operation_id=r.operation_id
       WHERE r.operation_id=? ORDER BY r.position LIMIT 65`,
  );
  const read = () => {
    const current = rows.all(id);
    requireCurrent(current.length === members.length);
    return current.map((row, index) => {
      const member = members[index],
        file = request.files[index];
      requireCurrent(
        member &&
          file &&
          row.position === index &&
          row.font_id === member.fontId &&
          row.owner_user_id === owner &&
          (selection.action === "activate"
            ? row.state === "staging" &&
              row.scope === "private" &&
              row.stage_prepared === 1 &&
              typeof row.stage_expires_at === "string" &&
              row.stage_expires_at > nowIso()
            : row.state === "ready") &&
          row.scope === member.scope &&
          row.filename === file.filename &&
          row.sha256 === file.sha256 &&
          row.size === file.size &&
          typeof row.faces_json === "string",
      );
      return row.faces_json;
    });
  };
  const original = read();
  const selected = members.map(({ fontId, scope }, index) => {
    const file = request.files[index],
      bytes = files[index],
      metadata = original[index];
    requireCurrent(file && bytes && metadata);
    const faces = fontInspectionSchema.shape.faces.parse(JSON.parse(metadata));
    const eligible = fontEngines(faces)?.includes(engine);
    if (
      engine === "xelatex" &&
      (!eligible || faces.length !== 1 || /\.ttc$/i.test(file.filename))
    ) {
      console.warn(
        JSON.stringify({
          event: "renderer_worker.font_load_rejected",
          engine,
          reason: eligible ? "collection" : "ineligible_face",
        }),
      );
      throw unavailable();
    }
    requireCurrent(eligible);
    return { fontId, scope, ...file, bytes, faces };
  });
  assertDistinctFontFaces(selected);
  const expected = selected.flatMap(({ fontId, scope, sha256, size, faces }) =>
    faces.map(({ index }) => ({
      id: fontId,
      scope,
      sha256,
      size,
      faceIndex: index,
    })),
  );
  requireCurrent(expected.length <= members.length * 32);
  const check = () => {
    checkClaim();
    checkOwnership();
    const heartbeat = db.settings.value<{
      workerId: string;
      stopping: boolean;
      at: string;
    } | null>("worker_heartbeat", null);
    const now = Date.now();
    requireCurrent(
      fontLeaseId(config, journal) === leaseId &&
        heartbeat &&
        heartbeat.workerId === workerId &&
        Object.is(heartbeat.stopping, false) &&
        Date.parse(heartbeat.at) <= now &&
        now - Date.parse(heartbeat.at) < 30000 &&
        config.workerId === workerId &&
        config.image === runtimeDigest &&
        storageRoot === config.storageRoot &&
        runtimeGeneration(config) === generation &&
        read().every((value, index) => value === original[index]) &&
        !running.aborted &&
        now >= started &&
        now < request.expires &&
        performance.now() < deadline,
    );
  };
  check();
  await requireCommittedFontRuntime(config, runtimeDigest);
  await active();
  check();

  // Warm first. Only a live verifier can supply the second stdin frame.
  let ready!: (cache: Buffer) => void;
  const prepared = new Promise<Buffer>((resolve) => {
    ready = resolve;
  });
  let send!: (token: Buffer) => void;
  // B19 can refuse the switch after warmup, before a challenge exists.
  const prepare = (cache: Buffer) =>
    new Promise<Buffer>((resolve, reject) => {
      running.throwIfAborted();
      running.addEventListener("abort", () => reject(unavailable()), {
        once: true,
      });
      send = resolve;
      ready(cache);
    });
  const first = selected[0];
  requireCurrent(first);
  const probe = (
    selected.length === 1
      ? loadFontIsolated(
          config,
          first.filename,
          first.bytes,
          running,
          journal,
          prepare,
          engine,
        ).then((result) => [result])
      : loadFontsIsolated(
          config,
          selected.map(({ filename, bytes }) => ({ filename, bytes })),
          running,
          journal,
          prepare,
          engine,
          true,
        )
  ).catch((error: unknown) => {
    if (engine === "xelatex" && !running.aborted)
      console.warn(
        JSON.stringify({
          event: "renderer_worker.font_load_rejected",
          engine,
          reason: "unverified_selection_cache_or_load",
        }),
      );
    throw error;
  });
  try {
    const cache = await Promise.race([
      prepared,
      probe.then(() => {
        throw unavailable();
      }),
    ]);
    const cacheSha256 = sha256Hex(cache);
    const lease: NonNullable<ReturnType<FontUpdateWorker["current"]>> = {
      leaseId,
      expiresAt: request.expires,
      runtimeDigest,
      engine,
      cacheSha256,
    };
    let used = false;
    const worker: FontUpdateWorker = {
      current() {
        check();
        return { ...lease };
      },
      async loadAndVerify(input, expiry) {
        requireCurrent(
          !used &&
            input.operationId === id &&
            input.revision === revision &&
            input.leaseId === leaseId &&
            input.expiresAt === lease.expiresAt &&
            input.runtimeDigest === runtimeDigest &&
            input.engine === engine &&
            input.cacheSha256 === cacheSha256 &&
            input.fonts.length === expected.length &&
            expected.every((face, index) => {
              const actual = input.fonts[index];
              return (
                actual &&
                actual.id === face.id &&
                actual.scope === face.scope &&
                actual.faceIndex === face.faceIndex &&
                actual.output.sha256 === face.sha256 &&
                actual.output.size === face.size
              );
            }),
        );
        used = true;
        await active();
        check();
        expiry.throwIfAborted();
        const cancel = () => stop.abort();
        expiry.addEventListener("abort", cancel, { once: true });
        try {
          send(
            createHash("sha256")
              .update(JSON.stringify([request, input]))
              .digest(),
          );
          const results = await probe;
          requireCurrent(results.length === selected.length);
          const loaded = selected.flatMap((file, index) => {
            const inspection = results[index]?.inspection;
            requireCurrent(
              inspection &&
                inspection.filename === file.filename &&
                matchesStoredFaces(inspection.faces, file.faces) &&
                inspection.output.sha256 === file.sha256 &&
                inspection.output.size === file.size,
            );
            return inspection.faces.map(({ index }) => ({
              id: file.fontId,
              scope: file.scope,
              faceIndex: index,
              output: inspection.output,
              stage: "usable" as const,
              state: "ready" as const,
              runtimeDigest,
              engine,
            }));
          });
          return {
            nonce: input.nonce,
            operationId: id,
            revision,
            leaseId,
            cacheSha256,
            loaded,
          };
        } finally {
          expiry.removeEventListener("abort", cancel);
        }
      },
      async recheckHandoff() {
        requireCurrent(used);
        await recheckTransfer();
        requireCurrent(sha256Hex(cache) === cacheSha256);
      },
    };
    await new FontUpdates(db.raw).switchSelection(
      storageRoot,
      selection,
      worker,
    );
  } finally {
    stop.abort();
    await probe.catch(() => undefined);
  }
}
