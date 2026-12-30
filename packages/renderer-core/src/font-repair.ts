import { lstatSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  fontEngines,
  fontIdSchema,
  jobResponseSchema,
} from "@latex-renderer/contracts";
import {
  fontBlobSchema,
  fontCatalogueEntrySchema,
  fontInspectionSchema,
  type FontBlob,
  type FontInspection,
  type FontSource,
} from "@latex-renderer/contracts/font-supply";
import {
  assertMinimumFreeStorage,
  assertSourceWritable,
  FontUpdates,
  lockdownGeneration,
  openStorageDirectory,
  registrationBlobs,
  verifyFontLoad,
  type FontUpdateWorker,
  type RendererDatabase,
} from "@latex-renderer/database";
import { verifyFontInspection } from "@latex-renderer/database/font-handoff";
import { newId, sha256Hex } from "@latex-renderer/shared";
import { withBackupProtection } from "../../../deploy/scripts/backup-source-protection.mjs";
import { acquireMutationLockOnHandle } from "../../../deploy/scripts/mutation-lock.mjs";
import type { localFontCatalogue } from "./font-catalogue.js";
import {
  generateVerifiedCache,
  type FontPackPreparation,
} from "./font-pack-cache.js";
import { packSwitchVerifier } from "./font-pack-evidence.js";
import type { FontPackSource } from "./font-pack-retrieval.js";
import {
  observeFiles,
  repairStorage,
  requireRepair,
  unchanged,
} from "./font-repair-storage.js";

type Catalogue = ReturnType<ReturnType<typeof localFontCatalogue>>;
type Transfer = Awaited<ReturnType<Catalogue["acquire"]>>;
type Lease = Omit<
  NonNullable<ReturnType<FontUpdateWorker["current"]>>,
  "cacheSha256"
>;

// Internal, explicit confirmation only. The operation owner supplies live
// authorization, the actor-bound B6 view and one restricted Worker lease.
export interface FontRepair {
  fontId: string;
  operationId: string;
  // The operation owner consumes the claim even on failure or cancellation.
  claim(operationId: string, plan: string): boolean;
  coordination: string;
  signal: AbortSignal;
  recipeSha256: string;
  authorizationRevision(
    owner: string,
    id: string,
    pin: FontSource,
  ): number | undefined;
  catalogue: Pick<Catalogue, "reviewed" | "repairBinding" | "acquire">;
  worker: FontUpdateWorker & {
    lease(): Lease | undefined;
    inspect(
      transfer: Transfer,
      expected: FontInspection,
      signal: AbortSignal,
    ): Promise<{
      original: Buffer;
      output: Buffer;
      unpack: FontInspection["unpack"];
      frame: Buffer;
    }>;
    generateAndLoad: FontPackPreparation["generateAndLoad"];
  };
}

function same(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function checked(bytes: Buffer, blob: FontBlob) {
  requireRepair(Buffer.isBuffer(bytes) && bytes.length === blob.size);
  const copy = Buffer.from(bytes);
  requireRepair(sha256Hex(copy) === blob.sha256);
  return copy;
}

function registration(db: RendererDatabase, owner: string, id: string) {
  const font = db.fonts.inspect(owner, id);
  const { record, rights, share, persist } = db.fonts.rights(owner, id);
  requireRepair(
    font.state === "ready" &&
      record?.source &&
      rights.server === "allow" &&
      persist === "allow" &&
      (font.scope === "shared"
        ? share === "allow"
        : rights.privateUse === "allow"),
  );
  const inspection = fontInspectionSchema.parse({
    filename: font.filename,
    faces: font.faces,
    original: record.original,
    output: record.output,
    unpack: record.unpack,
  });
  return {
    inspection,
    source: record.source,
    license: record.license,
    version: record.version,
    scope: font.scope,
    createdAt: font.createdAt,
    binding: new FontUpdates(db.raw).repairBinding(id),
  };
}

function snapshot(db: RendererDatabase, owner: string, request: FontRepair) {
  const { fontId, operationId, catalogue, worker, recipeSha256, coordination } =
    request;
  requireRepair(/^updop_[A-Za-z0-9_-]{1,80}$/.test(operationId));
  const user = db.users.get(owner);
  const generation = lockdownGeneration(db);
  requireRepair(
    user?.status === "active" &&
      user.role !== "user" &&
      generation !== undefined,
  );
  const target = registration(db, owner, fontId);
  const { inspection, source, license, version } = target;
  const { original, output, unpack, faces, filename } = inspection;
  const revision = request.authorizationRevision(
    owner,
    fontId,
    structuredClone(source),
  );
  requireRepair(
    revision !== undefined && Number.isSafeInteger(revision) && revision >= 0,
  );
  const live = worker.lease();
  requireRepair(live);
  const lease = {
    leaseId: live.leaseId,
    expiresAt: live.expiresAt,
    engine: live.engine,
    runtimeDigest: live.runtimeDigest,
  };
  requireRepair(
    lease.leaseId.trim() &&
      Number.isSafeInteger(lease.expiresAt) &&
      Date.now() < lease.expiresAt &&
      fontEngines(faces)?.includes(lease.engine),
  );
  jobResponseSchema.shape.runtimeDigest
    .unwrap()
    .unwrap()
    .parse(lease.runtimeDigest);
  fontBlobSchema.shape.sha256.parse(recipeSha256);
  const binding = catalogue.repairBinding(structuredClone(source));
  const review = catalogue.reviewed(structuredClone(source));
  requireRepair(binding && review);
  const entry = fontCatalogueEntrySchema.parse(review.entry);
  requireRepair(
    same(source, entry.source) &&
      same(license, entry.license) &&
      same(original, entry.original) &&
      same(output, review.output) &&
      entry.version === version &&
      entry.engines.includes(lease.engine) &&
      same(
        entry.faces,
        faces.map(({ index, family, style, postScriptName, weight }) => ({
          index,
          family,
          style,
          postScriptName,
          weight,
        })),
      ) &&
      (unpack
        ? entry.filename.toLowerCase().endsWith("." + unpack.format)
        : entry.filename.replace(/\.otc$/i, ".ttc") === filename) &&
      (review.archive
        ? license.rights.unpack === "allow"
        : same(source.artifact, original)),
  );

  // Every reference counts, including staging, retained and other owners'
  // records. Never infer their authority from a shared hash.
  const refs = db.raw
    .prepare(
      `SELECT font_id,role,size,sha256 FROM font_storage_blobs WHERE sha256 IN (?,?)
     ORDER BY font_id,role LIMIT 33`,
    )
    .all(original.sha256, output.sha256);
  requireRepair(refs.length <= 32);
  const ids = [
    ...new Set(
      refs.map((row) => {
        requireRepair(row.role === "original" || row.role === "output");
        const expected = inspection[row.role];
        requireRepair(
          row.sha256 === expected.sha256 && row.size === expected.size,
        );
        return String(row.font_id);
      }),
    ),
  ];
  requireRepair(
    ids.includes(fontId) && ids.length <= 16 && refs.length === 2 * ids.length,
  );
  const registrations = ids.map((id) => {
    const other = id === fontId ? target : registration(db, owner, id);
    if (id !== fontId)
      requireRepair(
        request.authorizationRevision(owner, id, structuredClone(source)) ===
          revision,
      );
    requireRepair(
      same(other.inspection, inspection) &&
        same(other.source, source) &&
        same(other.license, license) &&
        other.version === version,
    );
    return other;
  });
  return {
    owner,
    fontId,
    operationId,
    security: user.security_version,
    role: user.role,
    generation,
    coordination,
    recipeSha256,
    revision,
    lease,
    entry,
    binding: structuredClone(binding),
    archive: review.archive,
    target,
    ids,
    registrations,
  };
}

type Snapshot = ReturnType<typeof snapshot>;

async function recover(
  db: RendererDatabase,
  request: FontRepair,
  before: Snapshot,
  signal: AbortSignal,
  check: () => void,
) {
  const {
    target,
    entry,
    binding,
    archive,
    ids,
    lease,
    recipeSha256,
    revision,
  } = before;
  const { source, inspection } = target;
  const { worker, catalogue } = request;
  check();
  const transfer = await catalogue.acquire(structuredClone(source), signal);
  check();
  requireRepair(
    same(entry, transfer.entry) &&
      same(inspection.output, transfer.output) &&
      (transfer.member !== null) === archive &&
      sha256Hex(JSON.stringify(transfer.member)) === binding.member,
  );
  const bytes = checked(transfer.bytes, source.artifact);
  const result = await worker.inspect(
    { ...transfer, bytes },
    structuredClone(inspection),
    signal,
  );
  check();
  const original = checked(result.original, inspection.original);
  const output = checked(result.output, inspection.output);
  const verified = verifyFontInspection(
    inspection.filename,
    output,
    result.frame,
  );
  requireRepair(
    same(verified.inspection.faces, inspection.faces) &&
      same(result.unpack, inspection.unpack),
  );
  const { engine, runtimeDigest } = lease;
  const { cache } = await generateVerifiedCache(
    { engine, runtimeDigest, recipeSha256 },
    [inspection],
    () => Buffer.from(output),
    (input, stop) => worker.generateAndLoad(input, stop),
    signal,
    check,
    newId("repair"),
  );
  const current = () => {
    const live = worker.current();
    requireRepair(
      live &&
        live.cacheSha256 === cache.sha256 &&
        live.engine === engine &&
        live.runtimeDigest === runtimeDigest &&
        live.leaseId === lease.leaseId &&
        live.expiresAt === lease.expiresAt,
    );
    return live;
  };
  const { confirm } = await verifyFontLoad(
    db.raw,
    before.operationId,
    revision,
    ids,
    {
      current,
      loadAndVerify: (challenge, stop) => worker.loadAndVerify(challenge, stop),
    },
    signal,
  );
  check();
  confirm();
  return {
    confirm,
    replacements: new Map([
      [inspection.original.sha256, original],
      [inspection.output.sha256, output],
    ]),
  };
}

// Read-only capability. Consume the observation synchronously under the
// registration write lock. Never return a transferable success assertion.
export interface FontRecheck {
  fontId: string;
  signal: AbortSignal;
  expiresAt: number;
  authorizationRevision(owner: string, id: string): number | undefined;
  // Independent, live approval for this registration and generation only.
  currentPack?: (
    owner: string,
    id: string,
  ) =>
    | (Pick<FontPackSource, "pins" | "verify"> & { operationId: string })
    | undefined;
  observe(result: "missing" | "damaged" | "verified", startedAt: number): void;
}

function recheckSnapshot(
  db: RendererDatabase,
  owner: string,
  id: string,
  request: FontRecheck,
) {
  const revision = request.authorizationRevision(owner, id);
  requireRepair(
    revision !== undefined && Number.isSafeInteger(revision) && revision >= 0,
  );
  const approval = request.currentPack?.(owner, id);
  const trust = approval && {
    operationId: approval.operationId,
    pins: structuredClone(approval.pins),
    verify: approval.verify,
  };
  const user = db.users.get(owner);
  const generation = lockdownGeneration(db);
  const font = db.fonts.inspect(owner, id);
  // inspect also accepts another owner's shared font. rights requires ownership.
  const { record } = db.fonts.rights(owner, id);
  requireRepair(
    user?.status === "active" &&
      user.role !== "user" &&
      generation !== undefined &&
      font.state === "ready" &&
      font.id === id,
  );
  const binding = new FontUpdates(db.raw).recheckBinding(owner, id);
  if (binding?.pack)
    requireRepair(
      trust &&
        trust.operationId === binding.op.id &&
        typeof trust.verify === "function" &&
        Array.isArray(trust.pins),
    );
  else requireRepair(!trust);
  const members = (binding?.ids ?? [id]).map((member) =>
    member === id ? font : db.fonts.inspect(owner, member),
  );
  const roles = members.flatMap((member) => {
    const blobs = [...registrationBlobs(db.raw, member.id)];
    requireRepair(
      blobs.some(
        (blob) =>
          blob.role === "output" &&
          blob.sha256 === member.sha256 &&
          blob.size === member.size,
      ),
    );
    return blobs;
  });
  requireRepair(
    roles.filter((blob) => blob.role === "pack").length ===
      (binding?.pack?.blobs.length ?? 0),
  );
  return {
    owner,
    font,
    record,
    roles,
    revision,
    generation,
    security: user.security_version,
    role: user.role,
    binding,
    members,
    trust,
  };
}

export async function diagnoseRegistration(
  db: RendererDatabase,
  root: string,
  repair: string | undefined,
  authorize: () => void,
  audit: (id: string) => void,
  owner: string,
  minimumFree: number,
  request: FontRepair | FontRecheck,
) {
  const { fontId, signal: cancellation } = request;
  const coordination = "coordination" in request ? request.coordination : "";
  const startedAt = Date.now();
  const expiresAt =
    "observe" in request ? request.expiresAt : startedAt + 300_000;
  requireRepair(Number.isSafeInteger(expiresAt) && expiresAt > startedAt);
  const timeout = Math.min(300_000, expiresAt - startedAt);
  const deadline = performance.now() + timeout;
  let signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeout)]);
  signal.throwIfAborted();
  const recheck = "observe" in request ? request : undefined;
  if (recheck)
    requireRepair(
      repair === undefined && fontIdSchema.safeParse(fontId).success,
    );
  const initial = recheck && recheckSnapshot(db, owner, fontId, recheck);
  const font = initial?.font ?? db.fonts.inspect(owner, fontId);
  const blobs = new Map<string, FontBlob>();
  const manual = font.origin === "manual" || font.origin === "offline-pack";
  for (const { sha256, size } of initial?.roles ??
    registrationBlobs(db.raw, fontId)) {
    requireRepair(!blobs.has(sha256) || blobs.get(sha256)?.size === size);
    blobs.set(sha256, { sha256, size });
  }
  const inventory = [...blobs.values()];
  const pack = initial?.binding?.pack;
  // B19 bounds the content and detached files separately. Require the
  // complete role inventory to match that bounded index before reading.
  if (pack)
    requireRepair(
      blobs.size === pack.blobs.length &&
        pack.blobs.every(
          ({ sha256, size }) => blobs.get(sha256)?.size === size,
        ),
    );
  else
    requireRepair(
      inventory.reduce((sum, blob) => sum + blob.size, 0) <= 64 * 1024 ** 2,
    );
  const directory = await openStorageDirectory(root, ["fonts"]).catch(
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return undefined;
    },
  );
  const repaired: string[] = [];
  const guidance = "restore_same_bytes_from_backup" as const;
  function publish(
    result: Parameters<FontRecheck["observe"]>[0],
    verifyFiles: () => void,
  ) {
    if (!recheck) return;
    const confirm = () => {
      authorize();
      const current = recheckSnapshot(db, owner, fontId, recheck);
      requireRepair(
        initial?.trust?.verify === current.trust?.verify &&
          same(initial, current),
      );
      verifyFiles();
      const now = Date.now();
      requireRepair(
        recheck.fontId === fontId &&
          recheck.signal === cancellation &&
          recheck.expiresAt === expiresAt &&
          now >= startedAt &&
          now < expiresAt &&
          performance.now() < deadline,
      );
      signal.throwIfAborted();
    };
    db.transaction(() => {
      confirm();
      recheck.observe(result, startedAt);
      confirm();
    });
  }
  if (!directory) {
    // Loss of the entire store needs a coordinated restore, including
    // evidence files. Never create a new live store from a single pin.
    authorize();
    signal.throwIfAborted();
    requireRepair(repair === undefined);
    publish("missing", () =>
      requireRepair(!lstatSync(join(root, "fonts"), { throwIfNoEntry: false })),
    );
    return {
      findings: [{ id: fontId, kind: "missing" }],
      truncated: false,
      plan: null,
      repaired,
      guidance,
    };
  }
  try {
    const verified = recheck && new Map<string, number>();
    const files = await observeFiles(
      root,
      directory,
      inventory,
      signal,
      verified &&
        ((blob) => {
          verified.set(blob.sha256, blob.size);
        }),
    );
    authorize();
    signal.throwIfAborted();
    requireRepair(
      request.fontId === fontId &&
        ("observe" in request || request.coordination === coordination),
    );
    const issues = files.filter((file) => file.kind);
    const findings = issues.map(({ kind }) => ({
      id: fontId,
      kind: kind === "missing" ? "missing" : "damaged",
    }));
    const report = { findings, truncated: false, repaired };
    if (initial && verified) {
      requireRepair(
        files.length === inventory.length &&
          inventory.length > 0 &&
          inventory.every((blob, index) => same(blob, files[index]?.blob)),
      );
      const issue = issues[0];
      // Every role, including repeated references to a shared digest, needs
      // a positive read of exactly the registered bytes in this invocation.
      if (!issue) {
        requireRepair(
          initial.roles.every(
            ({ sha256, size }) => verified.get(sha256) === size,
          ),
        );
        if (pack) {
          const trust = initial.trust;
          requireRepair(trust);
          const verify = packSwitchVerifier({
            pins: trust.pins,
            verify: async (manifest, proof) => {
              signal.throwIfAborted();
              const claims = await trust.verify(manifest, proof, signal);
              signal.throwIfAborted();
              return claims;
            },
          });
          requireRepair(Object.is(await verify(root, pack, signal), true));
        }
      }
      publish(
        issue ? (issue.kind === "missing" ? "missing" : "damaged") : "verified",
        () => unchanged(root, directory, files),
      );
    }
    if (!issues.length) {
      requireRepair(repair === undefined);
      return { ...report, plan: null };
    }
    const record = initial
      ? initial.record
      : db.fonts.rights(owner, fontId).record;
    if (
      manual ||
      !record?.source ||
      issues.some(
        ({ blob }) =>
          blob.sha256 !== record.original.sha256 &&
          blob.sha256 !== record.output.sha256,
      )
    ) {
      requireRepair(repair === undefined);
      return {
        ...report,
        plan: null,
        guidance,
      };
    }
    if ("observe" in request) return { ...report, plan: null };
    const before = snapshot(db, owner, request);
    const plan = sha256Hex(JSON.stringify({ before, files }));
    if (repair === undefined) return { ...report, plan };
    requireRepair(
      repair === plan && process.geteuid?.() && isAbsolute(coordination),
    );
    signal = AbortSignal.any([
      signal,
      AbortSignal.timeout(
        Math.min(timeout, Math.max(0, before.lease.expiresAt - Date.now())),
      ),
    ]);
    const check = () => {
      authorize();
      assertSourceWritable(db);
      requireRepair(
        process.geteuid?.() &&
          performance.now() < deadline &&
          same(before, snapshot(db, owner, request)),
      );
      signal.throwIfAborted();
    };
    const lock = await acquireMutationLockOnHandle(directory);
    try {
      let confirmLoad: (() => void) | undefined;
      let claimed = false;
      const guarded = async (write: () => void) => {
        await withBackupProtection(coordination, (protectedIds) => {
          requireRepair(
            protectedIds &&
              inventory.every(
                (blob) => !protectedIds.has("font_" + blob.sha256),
              ),
          );
          db.transaction(() => {
            check();
            confirmLoad?.();
            assertMinimumFreeStorage(
              root,
              minimumFree +
                db.fonts.pendingBytes() +
                (confirmLoad
                  ? 0
                  : issues.reduce((sum, file) => sum + file.blob.size, 0)),
            );
            if (!claimed) {
              requireRepair(
                Object.is(request.claim(before.operationId, plan), true),
              );
              claimed = true;
              check();
            }
            write();
          });
        });
      };
      await repairStorage(root, directory, files, signal, guarded, async () => {
        const result = await recover(db, request, before, signal, check);
        confirmLoad = result.confirm;
        return result.replacements;
      });
      const final = await observeFiles(root, directory, inventory, signal);
      requireRepair(final.every((file) => !file.kind));
      await guarded(() => {
        unchanged(root, directory, final);
        for (const id of before.ids) audit(id);
      });
      repaired.push(...before.ids);
      return { ...report, plan };
    } finally {
      await lock.release();
    }
  } finally {
    await directory.close();
  }
}
