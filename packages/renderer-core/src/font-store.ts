export type { FontDeclaration, FontVersion } from "@latex-renderer/database";
import {
  constants,
  closeSync,
  openSync,
  lstatSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import {
  withBufferedIntake,
  writeUploadBody,
} from "@latex-renderer/zip-validation";
import { mkdir, open, readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { basename, dirname, join } from "node:path";
import {
  preparationInventory,
  preparationLoadGuard,
  type PreparationLoadCheck,
} from "./font-preparation-load.js";
import {
  fontUploadTimeoutMs,
  maxFontUploadBytes,
} from "@latex-renderer/contracts/font-upload";
import {
  directoryPath,
  openFontWorkspace,
  readOwnedFile,
  requestLimit,
  replyLimit,
  unavailable,
} from "@latex-renderer/database/font-handoff";
import { dispatchFonts } from "./font-dispatch.js";
import {
  fontPreparationDigest,
  type FontPreparationPlan,
} from "./font-preparation.js";
import {
  checkedPreparation,
  type PreparationEvidence,
} from "./font-preparation-staging.js";
import {
  assertDistinctFontFaces,
  assertMinimumFreeStorage,
  assertSourceWritable,
  assertUserStorageQuota,
  lockdownGeneration,
  requestSignal,
  openStorageDirectory,
  verifyStorageFile,
  selectableFont,
  FontUpdates,
  type claimFontPreparation,
  type RendererDatabase,
  type FontDeclaration,
  type FontVersion,
} from "@latex-renderer/database";
import {
  decodePageCursor,
  encodePageCursor,
  AppError,
  newId,
  pageSize,
  sha256Hex,
} from "@latex-renderer/shared";
import { syncDirectory } from "../../../deploy/scripts/durable-storage.mjs";
import {
  fontDeclarationSchema,
  fontEngines,
  fontIdSchema,
  maxFontFilenameBytes,
  registeredFontDetail,
  registeredFontSearch,
} from "@latex-renderer/contracts";
import type {
  FontBlob,
  FontInspection,
  FontRegistrationEvidence,
  FontSource,
} from "@latex-renderer/contracts/font-supply";
import { unpack, packHeader, maxHeader, invalidPack } from "./font-pack.js";
import type { OfflinePackEvidence } from "./font-pack-evidence.js";
import { diagnoseFonts } from "./font-diagnosis.js";
import type { FontRecheck, FontRepair } from "./font-repair.js";
import { inspectFont, maxFontBytes } from "./font-parser.js";

// Stores are request-scoped. Keep the slot until the verified bytes have
// drained, including when a slow client stops reading the response.
let activeExports = 0;
const exportIdleMs = 60_000;

function detail(font: FontVersion) {
  const engines = fontEngines(font.faces);
  return { ...font, ...(engines && { engines }) };
}

function validate(value: string, max: number) {
  if (
    typeof value !== "string" ||
    value.length > max ||
    !value.trim() ||
    value.includes("\0") ||
    /\p{Cs}/u.test(value) ||
    Buffer.byteLength(value) > max
  )
    throw new AppError(
      "FONT_DECLARATION",
      "Missing, invalid or oversized font declaration",
      400,
    );
  return value;
}

function reservation(
  userId: string,
  declaration: FontDeclaration,
  inspected: FontVersion["faces"],
  output: FontBlob,
) {
  const filename = declaration.filename;
  const declaredVersion = validate(declaration.version, 256);
  const licenseName = validate(declaration.licenseName, 256);
  const licenseText = validate(declaration.licenseText, 65536);
  const faces = JSON.stringify(inspected);

  const id = newId("font");
  const charge =
    output.size +
    Buffer.byteLength(
      faces + filename + licenseName + licenseText + declaredVersion,
    );
  return {
    id,
    userId,
    version: declaredVersion,
    licenseName,
    licenseText,
    filename,
    faces,
    sha256: output.sha256,
    size: output.size,
    charge,
  };
}

interface ReviewedInput {
  inspection: FontInspection;
  version: string;
  license: FontRegistrationEvidence["license"];
  source: FontSource;
}

function reviewedCandidate(
  userId: string,
  { inspection, version, license, source }: ReviewedInput,
  readBlob: (sha256: string) => Buffer,
) {
  const { original, output, unpack, faces, filename } = inspection;
  validate(filename, maxFontFilenameBytes);
  const licenseText = new TextDecoder("utf8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(readBlob(license.licenseText.sha256));
  const row = {
    ...reservation(
      userId,
      {
        filename,
        version,
        licenseText,
        licenseName: license.licenseName,
      },
      faces,
      output,
    ),
    origin: source.source,
  };
  const record = {
    fontId: row.id,
    ownerUserId: userId,
    version,
    origin: source.source,
    source,
    original,
    output,
    unpack,
    license,
  };
  return { row, record };
}

interface StoredBlob extends FontBlob {
  id: string;
  read: () => Buffer;
}

function distinctBlobs(
  blobs: (FontBlob & { id: string })[],
  read: (blob: FontBlob) => () => Buffer,
) {
  const distinct = new Map<string, StoredBlob>();
  for (const { id, sha256, size } of blobs) {
    if (distinct.has(sha256) && distinct.get(sha256)?.size !== size)
      throw invalidPack();
    distinct.set(sha256, { id, sha256, size, read: read({ sha256, size }) });
  }
  return [...distinct.values()];
}

// The caller supplies the authenticated user. Only the owner
// of a registration can publish it, after a fresh check of the admin role.
export class RendererFontStore {
  constructor(
    private readonly db: RendererDatabase,
    private readonly root: string,
    private readonly maxUserStorageBytes: number,
    private readonly minFreeStorageBytes: number,
    private readonly actorInfo?: { type: string; id: string },
    private readonly fontInspection?: { workerUid: number },
  ) {}

  private actor(userId: string) {
    const user = this.db.users.get(userId);
    if (user?.status !== "active")
      throw new AppError("FORBIDDEN", "Active account required", 403);
    return user;
  }

  private audit(userId: string, id: string, action: string) {
    this.db.audit({
      actorType: this.actorInfo?.type ?? "user",
      actorId: this.actorInfo?.id ?? userId,
      action: `font.${action}`,
      targetType: "font",
      targetId: id,
      result: "success",
    });
  }

  private administrator(userId: string) {
    if (this.actor(userId).role === "user")
      throw new AppError("FORBIDDEN", "Administrator required", 403);
  }

  diagnose(userId: string, repair?: string, target?: FontRepair | FontRecheck) {
    return diagnoseFonts(
      this.db,
      this.root,
      repair,
      () => this.administrator(userId),
      (id) => this.audit(userId, id, "repair"),
      target && { userId, minimumFree: this.minFreeStorageBytes, target },
    );
  }

  async exportPack(userId: string, ids: string[], signal?: AbortSignal) {
    this.administrator(userId);
    if (!ids.length || ids.length > 16 || new Set(ids).size !== ids.length)
      throw invalidPack();
    signal?.throwIfAborted();
    if (activeExports >= 2)
      throw new AppError("FONT_EXPORT_BUSY", "Too many requests", 503, {
        retryAfterSeconds: 2,
      });
    activeExports++;
    let released = false;
    let idle: ReturnType<typeof setTimeout> | undefined;
    let controller: ReadableStreamDefaultController<Uint8Array>;
    function release() {
      if (released) return;
      released = true;
      clearTimeout(idle);
      signal?.removeEventListener("abort", abort);
      activeExports--;
    }
    function abort() {
      controller.error(signal?.reason);
      release();
    }
    // A connected client that stops reading must not hold the slot.
    function watch() {
      clearTimeout(idle);
      idle = setTimeout(() => {
        controller.error(new Error("Font export stalled"));
        release();
      }, exportIdleMs);
      idle.unref();
    }
    try {
      const data = await this.buildPack(userId, ids, signal);
      signal?.throwIfAborted();
      let offset = 0;
      const body = new ReadableStream<Uint8Array>(
        {
          start(output) {
            controller = output;
            signal?.addEventListener("abort", abort, { once: true });
            watch();
          },
          pull(output) {
            watch();
            const chunk = data.slice(offset, offset + 65536);
            output.enqueue(chunk);
            offset += chunk.length;
            if (offset === data.length) {
              output.close();
              release();
            }
          },
          cancel: release,
        },
        { highWaterMark: 0 },
      );
      return new Response(body, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Cache-Control": "no-store",
        },
      });
    } catch (error) {
      release();
      throw error;
    }
  }

  private async buildPack(userId: string, ids: string[], signal?: AbortSignal) {
    const owned = this.db.raw.prepare(
      `SELECT 1 FROM font_versions WHERE id=? AND owner_user_id=? AND state='ready' AND ${selectableFont()}`,
    );
    const requireOwned = (id: string) => {
      if (!owned.get(id, userId))
        throw new AppError(
          "FONT_NOT_FOUND",
          "Font is missing or unavailable",
          404,
        );
    };
    const files = ids.map((id) => {
      requireOwned(id);
      const { filename, version, licenseName, licenseText, sha256, size } =
        this.inspect(userId, id);
      return { filename, version, licenseName, licenseText, sha256, size };
    });
    if (files.reduce((sum, file) => sum + file.size, 0) > maxFontBytes)
      throw invalidPack();
    const header = packHeader(files);
    const data = new Uint8Array(
      files.reduce((size, file) => size + file.size, header.length),
    );
    data.set(header);
    let offset = header.length;
    for (const file of files) {
      try {
        await verifyStorageFile(
          this.root,
          "fonts/" + file.sha256,
          file,
          "Font",
          (chunk) => {
            signal?.throwIfAborted();
            data.set(chunk, offset);
            offset += chunk.length;
          },
        );
      } catch {
        signal?.throwIfAborted();
        throw new AppError(
          "FONT_UNAVAILABLE",
          "Selected font is missing or unavailable",
          409,
        );
      }
    }
    signal?.throwIfAborted();
    this.db.transaction(() => {
      this.administrator(userId);
      for (const id of ids) {
        requireOwned(id);
        this.audit(userId, id, "export");
      }
    });
    return data;
  }

  async uploadStream(userId: string, request: Request, authorize?: () => void) {
    const [font] = await this.intake(userId, request, false, authorize);
    if (!font) throw invalidPack();
    return font;
  }

  async importPack(userId: string, request: Request, authorize?: () => void) {
    this.administrator(userId);
    const fonts = await this.intake(userId, request, true, authorize);
    return { fontIds: fonts.map((font) => font.id) };
  }

  // Reserve before reading. Only completed, size-checked transfers need a
  // random-access buffer, and their slot stays held through publication.
  private async intake(
    userId: string,
    request: Request,
    pack: boolean,
    authorize?: () => void,
  ) {
    const securityVersion = this.actor(userId).security_version;
    const isolated = this.fontInspection;
    const expires = Date.now() + fontUploadTimeoutMs;
    const deadline = performance.now() + fontUploadTimeoutMs;
    const generation = lockdownGeneration(this.db);
    const signal = isolated
      ? AbortSignal.any([
          requestSignal(request.signal),
          AbortSignal.timeout(fontUploadTimeoutMs),
        ])
      : request.signal;
    const checkWritable = () => {
      signal.throwIfAborted();
      if (
        isolated &&
        (Date.now() >= expires ||
          performance.now() >= deadline ||
          generation === undefined ||
          generation !== lockdownGeneration(this.db))
      )
        throw unavailable();
      authorize?.();
      if (pack) this.administrator(userId);
      assertSourceWritable(this.db);
      if (this.actor(userId).security_version !== securityVersion)
        throw new AppError("FORBIDDEN", "Active account required", 403);
    };
    checkWritable();
    const invalid = () =>
      new AppError("FONT_DECLARATION", "Invalid font declaration", 400);
    if (
      request.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase() !== "application/octet-stream"
    )
      throw new AppError(
        "UNSUPPORTED_MEDIA_TYPE",
        "Use application/octet-stream",
        415,
      );
    const length = request.headers.get("content-length");
    const limit = maxFontUploadBytes;
    const large = () =>
      new AppError("FONT_TOO_LARGE", "Font exceeds 32 MiB", 413);
    if (length !== null && !/^\d{1,10}$/.test(length)) throw invalid();
    const bytes = length === null ? limit : Number(length);
    if (bytes > limit) throw large();
    const body = request.body;
    if (!body || !bytes) throw invalid();
    const overhead = isolated
      ? requestLimit + replyLimit(pack ? 16 : 1) + 36
      : 0;
    const footprint = {
      bytes: bytes + overhead,
      inodes: isolated ? 4 : 1,
      destination: {
        directory: join(this.root, "fonts"),
        bytes: Math.min(bytes, maxFontBytes),
        inodes: pack ? 16 : 1,
      },
    };
    try {
      return await withBufferedIntake(
        this.root,
        userId,
        footprint,
        async (workspace) => {
          checkWritable();
          assertMinimumFreeStorage(
            this.root,
            this.minFreeStorageBytes + footprint.bytes,
          );
          // The exact metadata charge is checked atomically when publishing.
          assertUserStorageQuota(
            this.db,
            userId,
            this.maxUserStorageBytes,
            length === null ? 1 : Math.max(1, bytes - maxHeader - 1),
          );
          const apiUid = process.geteuid?.() ?? 0;
          const directory = isolated
            ? await openFontWorkspace(
                this.root,
                basename(dirname(workspace)),
                apiUid,
              )
            : undefined;
          try {
            const path = join(
              directory ? directoryPath(directory) : workspace,
              "upload",
            );
            const { received, sha256 } = await writeUploadBody(
              body,
              signal,
              path,
              {
                maxBytes: bytes,
                ...(length !== null && { claimedSize: bytes }),
                maxIntervals: 3,
                readOnlyGroup: !!isolated,
                checkWritable,
                tooLarge: () => (bytes === limit ? large() : invalid()),
              },
            );
            checkWritable();
            if (!received || (length !== null && received !== bytes))
              throw invalid();
            const read = () =>
              directory
                ? readOwnedFile(directory, "upload", apiUid, received)
                : readFile(path, { signal });
            const data = await read();
            if (data.length !== received || sha256Hex(data) !== sha256)
              throw invalid();
            const lf = data.subarray(0, maxHeader + 1).indexOf(10);
            if (lf < 0) throw invalid();
            const font = data.subarray(lf + 1);
            if (font.length > maxFontBytes) throw large();
            const manual = () => {
              let declaration: FontDeclaration;
              try {
                declaration = fontDeclarationSchema.parse(
                  JSON.parse(
                    new TextDecoder("utf8", { fatal: true }).decode(
                      data.subarray(0, lf),
                    ),
                  ),
                );
              } catch {
                throw invalid();
              }
              return [{ declaration, bytes: font }];
            };
            const inputs = pack ? unpack(data, lf) : manual();
            if (isolated) {
              if (!directory || !isolated.workerUid) throw unavailable();
              checkWritable();
              assertUserStorageQuota(
                this.db,
                userId,
                this.maxUserStorageBytes,
                font.length,
              );
              const faces = await dispatchFonts(
                directory,
                isolated.workerUid,
                inputs,
                sha256,
                expires,
                signal,
                checkWritable,
              );
              if (sha256Hex(await read()) !== sha256) throw unavailable();
              return await this.publish(
                userId,
                inputs,
                signal,
                pack,
                checkWritable,
                faces,
              );
            }
            return await this.publish(
              userId,
              inputs,
              signal,
              pack,
              checkWritable,
            );
          } finally {
            await directory?.close();
          }
        },
      );
    } catch (error) {
      if (isolated && signal.aborted) {
        request.signal.throwIfAborted();
        throw unavailable();
      }
      if (error instanceof AppError && error.code === "ZIP_INTAKE_BUSY")
        throw new AppError(
          "FONT_UPLOAD_BUSY",
          "Font uploads are busy. Retry shortly.",
          503,
          error.details,
        );
      if (error instanceof AppError && error.code === "INVALID_FONT")
        throw new AppError("INVALID_FONT", "Invalid or unsupported font", 400);
      throw error;
    }
  }

  async upload(userId: string, declaration: FontDeclaration, input: Buffer) {
    if (input.length > maxFontBytes)
      throw new AppError("FONT_TOO_LARGE", "Font exceeds 32 MiB", 413);
    if (this.fontInspection) {
      const header = Buffer.from(
        JSON.stringify(fontDeclarationSchema.parse(declaration)) + "\n",
      );
      return this.uploadStream(
        userId,
        new Request("http://localhost/fonts", {
          method: "POST",
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(header.length + input.length),
          },
          body: Buffer.concat([header, input]),
        }),
      );
    }
    const [font] = await this.publish(userId, [
      { declaration, bytes: Buffer.from(input) },
    ]);
    if (!font) throw invalidPack();
    return font;
  }

  // Internal handoff only. Intake supplies verified inspections and reviewed
  // source records. No request or unsigned transfer can supply these fields.
  async stageUpdate(
    userId: string,
    operationId: string,
    inputs: readonly ReviewedInput[],
    readBlob: (sha256: string) => Buffer,
    signal: AbortSignal,
    isCurrent: () => boolean,
    pack?: OfflinePackEvidence,
  ) {
    const updates = new FontUpdates(this.db.raw);
    const securityVersion = this.actor(userId).security_version;
    const checkWritable = () => {
      signal.throwIfAborted();
      assertSourceWritable(this.db);
      if (
        this.actor(userId).security_version !== securityVersion ||
        !Object.is(isCurrent(), true)
      )
        throw unavailable();
    };
    checkWritable();
    if (!inputs.length || inputs.length > 16) throw invalidPack();
    const prepared = pack
      ? await (
          await import("./font-pack-evidence.js")
        ).preparePackEvidence(pack, readBlob, checkWritable)
      : undefined;
    const read = prepared?.readBlob ?? readBlob;
    const candidates = inputs.map((input) =>
      reviewedCandidate(userId, input, read),
    );
    return this.storeFiles(
      signal,
      checkWritable,
      () => {
        const blobs = updates.stage(
          operationId,
          candidates,
          prepared?.evidence,
        );
        assertUserStorageQuota(this.db, userId, this.maxUserStorageBytes, 0);
        assertMinimumFreeStorage(
          this.root,
          this.minFreeStorageBytes + this.db.fonts.pendingBytes(),
        );
        return distinctBlobs(blobs, ({ sha256, size }) => () => {
          const bytes = read(sha256);
          if (bytes.length !== size || sha256Hex(bytes) !== sha256)
            throw invalidPack();
          return bytes;
        });
      },
      () => {
        assertUserStorageQuota(this.db, userId, this.maxUserStorageBytes, 0);
        const ids = candidates.map(({ row }) => row.id);
        updates.finishStage(operationId, ids);
        return ids;
      },
      () => updates.fail(operationId, "preparation"),
    );
  }

  // Staging alone never publishes. Only the offline issuer can commit the suffix.
  async stagePreparation(
    plan: FontPreparationPlan,
    evidence: PreparationEvidence,
    hold: NonNullable<ReturnType<typeof claimFontPreparation>>,
    signal: AbortSignal,
    isCurrent: () => boolean,
  ) {
    plan = structuredClone(plan);
    const planDigest = fontPreparationDigest(plan);
    const check = () => {
      if (!isCurrent() || !hold.active()) throw unavailable();
      signal.throwIfAborted();
    };
    check();
    const { userId } = plan.actor;
    const { inputs, blobs } = checkedPreparation(plan, evidence);
    const read = (hash: string) => {
      const bytes = blobs.get(hash);
      if (!bytes) throw unavailable();
      return bytes;
    };
    const candidates = inputs.map((input) => ({
      ...reviewedCandidate(userId, input, read),
      faceIndices: input.inspection.faces.map((face) => face.index),
      chargedBytes: input.chargedBytes,
    }));
    const ids = candidates.map(({ row }) => row.id);
    const inventory = () => preparationInventory(this.db, plan, ids);
    let reserved: ReturnType<typeof inventory>;
    const compare = () => {
      if (inventory().registrationDigest !== reserved.registrationDigest)
        throw unavailable();
    };
    return this.storeFiles(
      signal,
      check,
      () => {
        assertDistinctFontFaces([
          ...plan.selected.map(({ id }) => this.db.fonts.inspect(userId, id)),
          ...inputs.map((input) => input.inspection),
        ]);
        const required = hold.exchange(this.db, planDigest, candidates);
        reserved = inventory();
        const files = distinctBlobs(required, ({ sha256, size }) => {
          const bytes = read(sha256);
          if (bytes.length !== size) throw unavailable();
          return () => bytes;
        });
        if (files.length !== blobs.size) throw unavailable();
        check();
        return files;
      },
      () => {
        compare();
        let spent = false;
        return async (receiver: PreparationLoadCheck) => {
          if (spent) throw unavailable();
          spent = true;
          const { preparationId, actor, selected, engine, runtimeDigest } =
            plan;
          const { registrationDigest } = reserved;
          const guard = preparationLoadGuard(
            this.db,
            this.root,
            plan,
            planDigest,
            receiver,
            signal,
            hold.expiresAt,
            reserved,
            () => {
              check();
              compare();
            },
          );
          try {
            await guard.recheck();
            const batch = {
              preparationId,
              actor,
              selected,
              engine,
              runtimeDigest,
              planDigest,
              registrationDigest,
              expiresAt: guard.expiresAt,
              added: candidates.map(({ row, faceIndices }) => ({
                id: row.id,
                output: { sha256: row.sha256, size: row.size },
                faceIndices,
              })),
            };
            const copy = structuredClone(batch);
            const checkBatch = () => {
              if (!isDeepStrictEqual(copy, batch)) {
                guard.close();
                throw unavailable();
              }
            };
            const recheck = async () => {
              checkBatch();
              await guard.recheck();
              checkBatch();
            };
            guard.validate();
            hold.bindLoad(
              copy,
              guard.signal,
              recheck,
              () => {
                checkBatch();
                guard.validateLocked();
                checkBatch();
              },
              plan.scope === "private" && !plan.thirdParty,
            );
            try {
              await receiver.check(copy, guard.signal, recheck);
            } catch (error) {
              // The caller may lose its reply after SQLite committed.
              if (!hold.committed()) throw error;
            }
            if (!hold.committed()) await recheck();
          } finally {
            guard.close();
          }
        };
      },
      () => {
        for (const { row } of candidates)
          this.db.fonts.finish(row.id, "deleting");
      },
    );
  }

  private async publish(
    userId: string,
    inputs: { declaration: FontDeclaration; bytes: Buffer }[],
    signal?: AbortSignal,
    pack = false,
    checkWritable = () => {
      signal?.throwIfAborted();
      assertSourceWritable(this.db);
      if (pack) this.administrator(userId);
      else this.actor(userId);
    },
    verified?: FontVersion["faces"][],
  ) {
    checkWritable();
    const files = inputs.map(({ declaration, bytes }, index) => {
      const filename = validate(declaration.filename, maxFontFilenameBytes);
      const inspected = this.fontInspection
        ? verified?.[index]
        : inspectFont(filename, bytes);
      if (!inspected) throw unavailable();
      const row = reservation(userId, declaration, inspected, {
        sha256: sha256Hex(bytes),
        size: bytes.length,
      });
      return {
        bytes,
        row: { ...row, ...(pack && { origin: "offline-pack" }) },
      };
    });
    const charge = files.reduce((sum, file) => sum + file.row.charge, 0);
    return this.storeFiles(
      signal,
      checkWritable,
      () => {
        assertUserStorageQuota(
          this.db,
          userId,
          this.maxUserStorageBytes,
          charge,
        );
        assertMinimumFreeStorage(
          this.root,
          this.minFreeStorageBytes + this.db.fonts.pendingBytes() + charge,
        );
        for (const { row } of files) this.db.fonts.reserve(row);
        return files.map(({ row: { id, sha256, size }, bytes }) => ({
          id,
          sha256,
          size,
          read: () => bytes,
        }));
      },
      () => {
        // Staging rows are already charged, including the serialized faces.
        if (this.fontInspection)
          assertUserStorageQuota(this.db, userId, this.maxUserStorageBytes, 0);
        return files.map(({ row: { id } }) => {
          this.db.fonts.requireStaging(id);
          this.db.fonts.finish(id, "ready");
          this.audit(userId, id, pack ? "import" : "upload");
          return this.inspect(userId, id);
        });
      },
      () => {
        for (const { row } of files) this.db.fonts.finish(row.id, "deleting");
      },
    );
  }

  private async storeFiles<T>(
    signal: AbortSignal | undefined,
    checkWritable: () => void,
    reserve: () => StoredBlob[],
    finish: () => T,
    abandon: () => void,
  ) {
    const directory = join(this.root, "fonts");
    await mkdir(directory, { recursive: true, mode: 0o770 });
    const handle = await openStorageDirectory(this.root, ["fonts"]);
    const path = `/proc/self/fd/${handle.fd}/`;
    let reserved = false;
    try {
      const blobs = this.db.transaction(() => {
        checkWritable();
        return reserve();
      });
      reserved = true;
      for (const { id, sha256, size, read } of blobs) {
        checkWritable();
        const bytes = read();
        // Create the empty file while cleanup is fenced. Bulk I/O runs outside the lock.
        this.db.transaction(() => {
          this.db.fonts.requireStaging(id);
          closeSync(openSync(path + id, "wx", 0o640));
        });
        const file = await open(
          path + id,
          constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          this.db.fonts.requireStaging(id);
          checkWritable();
          const stat = await file.stat();
          if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 0)
            throw new AppError(
              "FONT_UNAVAILABLE",
              "Font storage is unavailable",
              503,
            );
          await file.writeFile(bytes, { signal });
          await file.sync();
        } finally {
          await file.close();
        }
        this.db.transaction(() => {
          this.db.fonts.requireStaging(id);
          if (lstatSync(path + sha256, { throwIfNoEntry: false }))
            unlinkSync(path + id);
          else renameSync(path + id, path + sha256);
        });
        await handle.sync();
        await syncDirectory(this.root);
        await verifyStorageFile(
          this.root,
          `fonts/${sha256}`,
          { size, sha256 },
          "Font",
        );
      }
      return this.db.transaction(() => {
        checkWritable();
        return finish();
      });
    } catch (error) {
      if (reserved) this.db.cleanupTransaction(abandon);
      throw error;
    } finally {
      await handle.close();
    }
  }

  list(userId: string, after = "") {
    this.actor(userId);
    return this.db.fonts.list(userId, after).map(detail);
  }
  page(userId: string, cursor?: string, limit = 20, includeFaces = false) {
    this.actor(userId);
    pageSize(limit, { maxSize: 50 });
    const after = decodePageCursor(cursor, ["id"], "fonts")?.id;
    if (after && !fontIdSchema.safeParse(after).success)
      throw new AppError("INVALID_CURSOR", "Cursor is invalid", 400);
    const rows = this.db.fonts.list(userId, after, limit + 1);
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const items = rows.map(
      ({ id, filename, version, licenseName, scope, state, size, faces }) => ({
        id,
        filename,
        version,
        licenseName,
        scope,
        state,
        size,
        family: faces[0]?.family ?? "",
        ...(includeFaces && {
          faces: faces.map(({ family, style }) => ({ family, style })),
          engines: fontEngines(faces),
        }),
      }),
    );
    const last = items.at(-1);
    return {
      items,
      hasMore,
      nextCursor:
        hasMore && last ? encodePageCursor({ id: last.id }, "fonts") : null,
    };
  }

  registeredFonts(
    userId: string,
    cursor?: string,
    fontId?: string,
    pageSize?: number,
  ) {
    return fontId
      ? registeredFontDetail(this.inspect(userId, requireFontId(fontId)))
      : registeredFontSearch(this.page(userId, cursor, pageSize));
  }

  inspect(userId: string, id: string) {
    this.actor(userId);
    return detail(this.db.fonts.inspect(userId, id));
  }
  change(userId: string, id: string, action: "share" | "disable" | "delete") {
    this.db.transaction(() => {
      assertSourceWritable(this.db);
      const user = this.actor(userId);
      if (action === "share")
        assertDistinctFontFaces([this.db.fonts.inspect(userId, id)]);
      this.db.fonts.change(user, id, action);
      this.audit(userId, id, action);
    });
  }
}

export function fontStoreForRequest(
  deps: {
    database: RendererDatabase;
    storageRoot?: string | undefined;
    maxUserStorageBytes: number;
    minFreeStorageBytes?: number | undefined;
    fontInspection?: { workerUid: number };
  },
  actor: { userId: string; type: string; id: string },
  action: "read" | "write" | "upload",
) {
  if (!deps.storageRoot)
    throw new AppError("FONT_UNAVAILABLE", "Font storage is unavailable", 503);
  const minute = new Date();
  minute.setUTCSeconds(0, 0);
  const count = deps.database.remoteMcp.incrementRateLimit(
    actor.userId,
    "font." + action,
    minute.toISOString(),
  );
  if (count > { read: 120, write: 30, upload: 10 }[action])
    throw new AppError("RATE_LIMITED", "Too many requests", 429, {
      retryAfterSeconds: 60,
    });
  return new RendererFontStore(
    deps.database,
    deps.storageRoot,
    deps.maxUserStorageBytes,
    deps.minFreeStorageBytes ?? 0,
    actor,
    deps.fontInspection,
  );
}

export function checkFontSelection(input: unknown) {
  if (input && typeof input === "object" && "fontIds" in input) {
    const ids = input.fontIds;
    if (Array.isArray(ids) && ids.length > 16)
      throw new AppError("FONT_LIMIT", "Select at most 16 fonts", 422);
    if (
      !Array.isArray(ids) ||
      ids.some((id) => !fontIdSchema.safeParse(id).success)
    )
      throw new AppError(
        "FONT_NOT_FOUND",
        "Font is missing or unavailable",
        422,
      );
  }
  return input;
}

export function requireFontId(value: string) {
  if (!fontIdSchema.safeParse(value).success)
    throw new AppError("FONT_NOT_FOUND", "Font is missing or unavailable", 404);
  return value;
}
