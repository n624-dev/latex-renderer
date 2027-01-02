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
import {
  admitScheduledFamily,
  type FamilyGrant,
} from "./font-update-admission.js";
import { withFamilyWorker } from "./font-family-dispatch.js";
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
  assertFamilyFileCount,
  checkCollectionNames,
  fontFamilyGroups,
  familyPin,
  recordFontLookup,
  isFamilyItem,
  withFontUpdateOwner,
  withFontUpdateWorker,
  type FontUpdateWorker,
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
import {
  fontInspectionSchema,
  fontRegistrationEvidenceSchema,
  texFontFilename,
  type FontBlob,
  type FontInspection,
  type FontRegistrationEvidence,
  type FontShareTerms,
  type FontSource,
} from "@latex-renderer/contracts/font-supply";
import { fontContentBudget } from "./font-content.js";
import { unpack, packHeader, maxHeader, invalidPack } from "./font-pack.js";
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

// Only pass display fields to the administrator. Unregistered acquisitions
// have embedded metadata but no recorded sharing decision.
export function fontShareTerms(
  file: Pick<FontVersion, "filename" | "faces"> &
    Partial<Pick<FontVersion, "licenseName" | "licenseText">>,
  share: FontShareTerms["share"],
): FontShareTerms {
  return {
    filename: file.filename,
    licenseName: file.licenseName ?? "",
    licenseText: file.licenseText ?? "",
    share,
    faces: file.faces.map(
      ({ family, style, fsType, licenseName, licenseText }) => ({
        family,
        style,
        fsType,
        ...(licenseName && { licenseName }),
        ...(licenseText && { licenseText }),
      }),
    ),
  };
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
  localFamily = false,
) {
  const filename = declaration.filename;
  const declaredVersion =
    localFamily && declaration.version === ""
      ? ""
      : validate(declaration.version, 256);
  const licenseName =
    declaration.licenseName === ""
      ? ""
      : validate(declaration.licenseName, 256);
  const licenseText =
    declaration.licenseText === ""
      ? ""
      : validate(declaration.licenseText, 65536);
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

type LocalInput = {
  declaration: FontDeclaration;
  bytes: Buffer;
  originalFilename?: string;
};
function localInput({ declaration, bytes }: LocalInput): LocalInput {
  const filename = texFontFilename(declaration.filename);
  return filename === declaration.filename
    ? { declaration, bytes }
    : {
        declaration: { ...declaration, filename },
        bytes,
        originalFilename: declaration.filename,
      };
}
type BeginRegistration = (
  files: readonly Pick<FontVersion, "filename" | "faces">[],
) => Promise<void>;
type ChooseLocalFamily = (
  choices: Omit<ReturnType<typeof fontFamilyGroups>[number], "positions">[],
) => readonly string[] | Promise<readonly string[]>;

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
  const licenseText = !license
    ? ""
    : new TextDecoder("utf8", {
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
        licenseName: license?.licenseName ?? "",
      },
      faces,
      output,
    ),
    origin: source.source,
  };
  const record = {
    fontId: row.id,
    ...(inspection.originalFilename && {
      originalFilename: inspection.originalFilename,
    }),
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
    private readonly actorInfo?: {
      type: string;
      id: string;
      appRead?: boolean;
    },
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

  // Internal family intake reuses the bounded local transfer. A chooser
  // receives only display data and must return one complete group.
  async importLocalFamily(
    userId: string,
    request: Request | readonly Request[],
    choose: ChooseLocalFamily,
    authorize: () => void,
    scope?: "shared" | "private",
    beginRegistration?: BeginRegistration,
  ) {
    const pack = request instanceof Request;
    if (scope && !this.fontInspection?.workerUid) throw unavailable();
    if (pack || scope === "shared") this.administrator(userId);
    const uploads = pack ? [request] : request;
    assertFamilyFileCount(uploads.length);
    if (!uploads.length) throw invalidPack();
    const security = this.actor(userId).security_version;
    const generation = lockdownGeneration(this.db);
    const deadline = performance.now() + fontUploadTimeoutMs;
    const signal = AbortSignal.any([
      ...uploads.map((file) => file.signal),
      AbortSignal.timeout(fontUploadTimeoutMs),
    ]);
    const current = () => {
      signal.throwIfAborted();
      authorize();
      if (pack || scope === "shared") this.administrator(userId);
      assertSourceWritable(this.db);
      if (
        security !== this.actor(userId).security_version ||
        generation === undefined ||
        generation !== lockdownGeneration(this.db) ||
        performance.now() >= deadline
      )
        throw unavailable();
    };
    const inputs: LocalInput[] = [];
    const faces: FontVersion["faces"][] = [];
    let total = 0;
    for (const file of uploads) {
      current();
      await this.intake(userId, file, pack, current, (parts, inspections) => {
        current();
        for (const part of parts) {
          total += part.bytes.length;
          if (total > 64 * 1024 ** 2)
            throw new AppError(
              "FONT_LIMIT",
              "Selected fonts exceed 64 MiB",
              422,
            );
          inputs.push(part);
        }
        if (inspections) faces.push(...inspections);
      });
    }
    if (this.fontInspection && faces.length !== inputs.length)
      throw unavailable();
    const [first] = await this.publish(
      userId,
      inputs,
      signal,
      pack,
      current,
      faces,
      choose,
      scope,
      beginRegistration,
    );
    if (!first) throw invalidPack();
    return { id: first.id };
  }

  // Reserve before reading. Only completed, size-checked transfers need a
  // random-access buffer, and their slot stays held through publication.
  private async intake(
    userId: string,
    request: Request,
    pack: boolean,
    authorize?: () => void,
    collect?: (
      parts: LocalInput[],
      inspections?: FontVersion["faces"][],
    ) => void,
  ) {
    const securityVersion = this.actor(userId).security_version;
    const isolated = this.fontInspection;
    if (isolated && !isolated.workerUid) throw unavailable();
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
            collect
              ? 0
              : length === null
                ? 1
                : Math.max(1, bytes - maxHeader - 1),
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
            const inputs = (pack ? unpack(data, lf) : manual()).map(localInput);
            if (pack)
              checkCollectionNames(
                inputs.map((input) => input.declaration.filename),
              );
            if (isolated) {
              if (!directory || !isolated.workerUid) throw unavailable();
              checkWritable();
              assertUserStorageQuota(
                this.db,
                userId,
                this.maxUserStorageBytes,
                collect ? 0 : font.length,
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
              if (collect) {
                collect(inputs, faces);
                return [];
              }
              return await this.publish(
                userId,
                inputs,
                signal,
                pack,
                checkWritable,
                faces,
              );
            }
            if (collect) {
              collect(inputs);
              return [];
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
      localInput({ declaration, bytes: Buffer.from(input) }),
    ]);
    if (!font) throw invalidPack();
    return font;
  }

  // Resolve the trusted peer locally. This path never accepts a client receipt.
  private dispatch(userId: string, authorize: () => void) {
    const workerUid = this.fontInspection?.workerUid;
    if (!workerUid) throw unavailable();
    return {
      database: this.db,
      storageRoot: this.root,
      workerUid,
      userId,
      minFreeStorageBytes: this.minFreeStorageBytes,
      authorize,
    };
  }
  private shareFamily(userId: string, id: string) {
    for (const member of this.db.fonts.change(this.actor(userId), id, "share"))
      this.audit(userId, member, "share");
  }
  private rejectDuplicates(
    userId: string,
    scope: "private" | "shared",
    hashes: string[],
    except: string[] = [],
  ) {
    const existing = this.db.raw.prepare(
      `SELECT id FROM font_versions WHERE state IN ('ready','disabled') AND scope=? AND (scope='shared' OR owner_user_id=?) AND sha256=? AND ${selectableFont()}`,
    );
    if (
      hashes.some((hash) =>
        existing
          .all(scope, userId, hash)
          .some((row) => !except.includes(String(row.id))),
      )
    )
      throw new AppError("FONT_CONFLICT", "Font already registered", 409);
  }
  async applyFamily(
    userId: string,
    registration: {
      pin: FontSource;
      lookup?: import("@latex-renderer/contracts/font-supply").FontLookup;
      observed?: ReadonlySet<string>;
      personalAttempt?: string;
      inputs: readonly ReviewedInput[];
      check: () => void;
      readBlob: (hash: string) => Buffer;
    },
    expected: { id: string; revision: number } | null,
    worker: FontUpdateWorker | undefined,
    signal: AbortSignal,
    authorize: () => void,
    scope?: "private" | "shared",
    scheduled?: {
      operationId: string;
      updateManager: { state(): Promise<unknown> };
      current(): FamilyGrant | undefined;
      started(id: string): void;
    },
  ) {
    if (
      scheduled &&
      (scope || worker || !expected || !this.fontInspection?.workerUid)
    )
      throw unavailable();
    if (scope && (worker || expected || !this.fontInspection?.workerUid))
      throw unavailable();
    const updates = new FontUpdates(this.db.raw);
    const pin = structuredClone(registration.pin);
    if (!isDeepStrictEqual(pin, familyPin(pin.itemId, registration.inputs)))
      throw invalidPack();
    const securityVersion = this.actor(userId).security_version;
    const check = () => {
      signal.throwIfAborted();
      authorize();
      if (scope !== "private") this.administrator(userId);
      assertSourceWritable(this.db);
      if (
        this.actor(userId).security_version !== securityVersion ||
        !isDeepStrictEqual(pin, registration.pin)
      )
        throw unavailable();
    };
    const { targetId, revision, expectedActive } = this.db.transaction(() => {
      registration.check();
      check();
      if (scope)
        this.rejectDuplicates(
          userId,
          scope,
          registration.inputs.map((f) => f.inspection.output.sha256),
        );
      const existing = this.db.raw
        .prepare(
          `SELECT t.id,t.revision,t.enabled,t.removed_revision,o.id AS active,r.font_id FROM font_update_targets t
        LEFT JOIN font_update_operations o ON o.target_id=t.id AND o.role='active'
        LEFT JOIN font_update_registrations r ON r.operation_id=o.id AND r.position=0
        WHERE t.owner_user_id=? AND t.provider=? AND t.item_id=?`,
        )
        .get(userId, pin.source, pin.itemId);
      if (expected) {
        if (
          !existing ||
          existing.revision !== expected.revision ||
          existing.font_id !== expected.id ||
          !existing.enabled ||
          typeof existing.active !== "string"
        )
          throw unavailable();
        return {
          targetId: Number(existing.id),
          revision: expected.revision,
          expectedActive: existing.active,
        };
      }
      if (scope && existing?.active)
        throw new AppError("FONT_CONFLICT", "Font already registered", 409);
      if (
        existing?.active ||
        (existing && !existing.enabled && !existing.removed_revision)
      )
        throw unavailable();
      const targetId = existing
        ? Number(existing.id)
        : updates.create(userId, pin.source, pin.itemId);
      const revision = existing?.enabled
        ? Number(existing.revision)
        : updates.configure(targetId, Number(existing?.revision ?? 0), {
            enabled: true,
            normal: false,
            security: false,
            pin: "preserve",
          }).revision;
      return { targetId, revision, expectedActive: null };
    });
    const publish = async (
      id: string,
      checkOwner: () => void,
      checkApplication?: () => Promise<void>,
    ) => {
      const current = () => {
        check();
        checkOwner();
        return true;
      };
      try {
        scheduled?.started(id);
        const [first] = await this.stageUpdate(
          userId,
          id,
          registration.inputs,
          registration.readBlob,
          signal,
          current,
          registration.check,
        );
        if (!first) throw invalidPack();
        const activate = (reader: FontUpdateWorker) =>
          updates.switchSelection(
            this.root,
            {
              id,
              revision: revision + 1,
              expectedActive,
              action: "activate",
            },
            reader,
            (members) => {
              if (scope)
                this.rejectDuplicates(
                  userId,
                  scope,
                  registration.inputs.map((f) => f.inspection.output.sha256),
                );
              registration.check();
              current();
              if (scope || scheduled)
                assertMinimumFreeStorage(this.root, this.minFreeStorageBytes);
              assertUserStorageQuota(
                this.db,
                userId,
                this.maxUserStorageBytes,
                0,
              );
              for (const member of members)
                this.audit(userId, member, "import");
            },
            signal,
            scope || scheduled
              ? () => {
                  if (scope) {
                    check();
                    if (scope === "shared") this.shareFamily(userId, first);
                    check();
                  }
                  if (!registration.lookup || !registration.observed)
                    throw invalidPack();
                  recordFontLookup(
                    this.db.raw,
                    id,
                    registration.lookup,
                    registration.observed,
                  );
                  if (registration.personalAttempt) check();
                }
              : undefined,
            checkApplication,
          );
        if (worker) await activate(worker);
        else if (scope || scheduled)
          await withFamilyWorker(
            this.dispatch(userId, current),
            registration.inputs.map(({ inspection }) => ({
              filename: inspection.filename,
              bytes: registration.readBlob(inspection.output.sha256),
              faces: inspection.faces,
            })),
            signal,
            activate,
          );
        else throw unavailable();
        return { id: first, targetId, revision: revision + 1 };
      } catch (error) {
        this.db.cleanupTransaction(() => {
          if (
            this.db.raw
              .prepare(
                "SELECT 1 FROM font_update_operations WHERE id=? AND status='running'",
              )
              .get(id)
          )
            updates.fail(id, signal.aborted ? "cancelled" : "validation");
        });
        throw error;
      }
    };
    if (scheduled) {
      let published: Awaited<ReturnType<typeof publish>> | undefined;
      await admitScheduledFamily(
        {
          database: this.db,
          root: this.root,
          updateManager: scheduled.updateManager,
        },
        {
          operationId: scheduled.operationId,
          ownerId: userId,
          securityVersion,
          targetId,
          revision,
          priority: "normal",
          pin,
          reviewSha256: pin.artifact.sha256,
        },
        () => scheduled.current(),
        () => {
          registration.check();
          check();
        },
        async (id, owner, application) => {
          published = await publish(id, owner, application);
        },
        signal,
      );
      if (!published) throw unavailable();
      return published;
    }
    return withFontUpdateOwner(
      this.db,
      this.root,
      {
        type: "apply",
        ownerId: userId,
        securityVersion,
        targetId,
        revision,
        pin,
        reviewSha256: pin.artifact.sha256,
      },
      (id, at, _grant, directoryId) => {
        registration.check();
        check();
        updates.start(
          targetId,
          revision,
          { id, type: "apply", priority: "normal", pin, directoryId },
          at,
        );
        return id;
      },
      publish,
      scope === "private"
        ? () => {
            check();
            return true;
          }
        : undefined,
      registration.personalAttempt,
    );
  }

  async rollbackFamily(
    userId: string,
    expected: { id: string; revision: number },
    worker: FontUpdateWorker,
    signal: AbortSignal,
    authorize: () => void,
  ) {
    const version = this.actor(userId).security_version;
    const generation = lockdownGeneration(this.db);
    const current = () => {
      signal.throwIfAborted();
      authorize();
      this.administrator(userId);
      assertSourceWritable(this.db);
      return (
        generation !== undefined &&
        generation === lockdownGeneration(this.db) &&
        version === this.actor(userId).security_version
      );
    };
    if (!current()) throw unavailable();
    const row = this.db.raw
      .prepare(
        `SELECT a.id AS active,p.id AS previous,t.item_id FROM font_update_targets t
      JOIN font_update_operations a ON a.target_id=t.id AND a.role='active'
      JOIN font_update_registrations r ON r.operation_id=a.id AND r.position=0
      JOIN font_update_operations p ON p.target_id=t.id AND p.role='last_good'
      WHERE r.font_id=? AND t.owner_user_id=? AND t.revision=?`,
      )
      .get(expected.id, userId, expected.revision);
    if (!row || !isFamilyItem(String(row.item_id))) throw unavailable();
    const request = {
      id: String(row.previous),
      revision: expected.revision,
      expectedActive: String(row.active),
      action: "rollback" as const,
    };
    await withFontUpdateWorker(
      this.db,
      this.root,
      request.id,
      current,
      async (recheck) => {
        await new FontUpdates(this.db.raw).switchSelection(
          this.root,
          request,
          worker,
          recheck,
          signal,
        );
      },
      "rollback",
    );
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
    checkBatch?: () => void,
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
    assertFamilyFileCount(inputs.length);
    if (!inputs.length) throw invalidPack();
    // Pin the actual inspected contents before creating a staging row. The
    // outer archive belongs to the source adapter, not the storage inventory.
    checkCollectionNames(inputs.map(({ inspection }) => inspection.filename));
    const verified = new Map<string, Buffer>();
    const budget = fontContentBudget("family");
    const candidates = structuredClone(inputs).map((input) => {
      const inspection = fontInspectionSchema.parse(input.inspection);
      assertDistinctFontFaces([inspection]);
      const { original, output, unpack } = inspection;
      for (const blob of [
        original,
        output,
        ...(unpack ? [unpack.options] : []),
      ]) {
        budget.record(blob);
        if (verified.has(blob.sha256)) continue;
        checkWritable();
        const bytes = readBlob(blob.sha256);
        if (!Buffer.isBuffer(bytes) || bytes.length !== blob.size)
          throw invalidPack();
        const copy = Buffer.from(bytes);
        if (sha256Hex(copy) !== blob.sha256) throw invalidPack();
        verified.set(blob.sha256, copy);
      }
      return reviewedCandidate(userId, { ...input, inspection }, readBlob);
    });
    return this.storeFiles(
      signal,
      checkWritable,
      () => {
        checkBatch?.();
        const blobs = updates.stage(operationId, candidates);
        assertUserStorageQuota(this.db, userId, this.maxUserStorageBytes, 0);
        assertMinimumFreeStorage(
          this.root,
          this.minFreeStorageBytes + this.db.fonts.pendingBytes(),
        );
        return distinctBlobs(blobs, ({ sha256, size }) => () => {
          const bytes = verified.get(sha256) ?? readBlob(sha256);
          if (bytes.length !== size || sha256Hex(bytes) !== sha256)
            throw invalidPack();
          return bytes;
        });
      },
      () => {
        assertUserStorageQuota(this.db, userId, this.maxUserStorageBytes, 0);
        const ids = candidates.map(({ row }) => row.id);
        checkBatch?.();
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
    inputs: LocalInput[],
    signal?: AbortSignal,
    pack = false,
    checkWritable = () => {
      signal?.throwIfAborted();
      assertSourceWritable(this.db);
      if (pack) this.administrator(userId);
      else this.actor(userId);
    },
    verified?: FontVersion["faces"][],
    choose?: ChooseLocalFamily,
    scope?: "shared" | "private",
    beginRegistration?: BeginRegistration,
  ) {
    checkWritable();
    checkCollectionNames(inputs.map(({ declaration }) => declaration.filename));
    const inspectedFiles = inputs.map(
      ({ declaration, bytes, originalFilename }, index) => {
        const filename = validate(declaration.filename, maxFontFilenameBytes);
        const inspected = this.fontInspection
          ? verified?.[index]
          : inspectFont(filename, bytes);
        if (!inspected) throw unavailable();
        const row = reservation(
          userId,
          declaration,
          inspected,
          { sha256: sha256Hex(bytes), size: bytes.length },
          Boolean(choose),
        );
        if (originalFilename) row.charge += Buffer.byteLength(originalFilename);
        return {
          originalFilename,
          bytes,
          faces: inspected,
          filename,
          row: { ...row, ...(pack && { origin: "offline-pack" }) },
        };
      },
    );
    let files = inspectedFiles;
    if (choose) {
      const groups = fontFamilyGroups(inspectedFiles);
      const names =
        groups.length === 1
          ? groups[0]?.names
          : await choose(
              groups.map(({ names, families, fileCount, faceCount }) =>
                structuredClone({ names, families, fileCount, faceCount }),
              ),
            );
      const selected = groups.find(
        (group) =>
          names &&
          names.length === group.names.length &&
          group.names.every((name) => names.includes(name)),
      );
      if (!selected) throw invalidPack();
      files = inspectedFiles.filter((_, i) => selected.positions.includes(i));
      assertDistinctFontFaces(files);
      if (files.length > 1) {
        const extra = Buffer.byteLength(
          JSON.stringify(files.map(({ row }) => row.id)),
        );
        for (const { row } of files) row.charge += extra;
      }
      checkWritable();
    }
    if (scope) {
      if (!beginRegistration) throw unavailable();
      await beginRegistration(files);
      checkWritable();
    }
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
        if (scope)
          this.rejectDuplicates(
            userId,
            scope,
            files.map((f) => f.row.sha256),
          );
        for (const { row, originalFilename } of files) {
          this.db.fonts.reserve(row);
          if (originalFilename)
            this.db.raw
              .prepare(
                "INSERT INTO font_collection_names(font_id,original_filename) VALUES (?,?)",
              )
              .run(row.id, originalFilename);
        }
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
        if (choose && files.length > 1)
          this.db.fonts.bindLocalFamily(files.map(({ row }) => row.id));
        const published = files.map(({ row: { id } }) => {
          this.db.fonts.requireStaging(id);
          this.db.fonts.finish(id, "ready");
          this.audit(userId, id, pack ? "import" : "upload");
          return this.inspect(userId, id);
        });
        const first = published[0];
        if (choose && first && published.length > 1)
          this.db.fonts.requireLocalFamily(first.id);
        if (scope && first) {
          checkWritable();
          assertMinimumFreeStorage(this.root, this.minFreeStorageBytes);
          this.rejectDuplicates(
            userId,
            scope,
            files.map((f) => f.row.sha256),
            published.map((p) => p.id),
          );
          if (scope === "shared") this.shareFamily(userId, first.id);
          checkWritable();
        }
        return published;
      },
      () => {
        for (const { row } of files) this.db.fonts.finish(row.id, "deleting");
      },
      scope
        ? async (commit) => {
            if (!this.fontInspection?.workerUid || !signal) throw unavailable();
            return withFamilyWorker(
              this.dispatch(userId, checkWritable),
              files,
              signal,
              async (worker) => {
                const lease = worker.current();
                if (!lease) throw unavailable();
                await worker.loadAndVerify(
                  {
                    ...lease,
                    nonce: newId("load"),
                    operationId: newId("local"),
                    revision: 0,
                    fonts: files.flatMap(({ row, faces }) =>
                      faces.map(({ index }) => ({
                        id: row.id,
                        scope: "private" as const,
                        faceIndex: index,
                        output: { sha256: row.sha256, size: row.size },
                      })),
                    ),
                  },
                  signal,
                );
                for (const {
                  row: { sha256, size },
                } of files) {
                  checkWritable();
                  await verifyStorageFile(
                    this.root,
                    "fonts/" + sha256,
                    { size, sha256 },
                    "Font",
                  );
                }
                await worker.recheckHandoff?.();
                return commit();
              },
            );
          }
        : undefined,
    );
  }

  private async storeFiles<T>(
    signal: AbortSignal | undefined,
    checkWritable: () => void,
    reserve: () => StoredBlob[],
    finish: () => T,
    abandon: () => void,
    verify?: (commit: () => T) => Promise<T>,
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
      const commit = () =>
        this.db.transaction(() => {
          checkWritable();
          return finish();
        });
      return verify ? await verify(commit) : commit();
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
  familyPage(
    userId: string,
    scope: FontVersion["scope"],
    cursor?: string,
    limit = 20,
  ) {
    return this.db.readSnapshot(() => {
      this.actor(userId);
      pageSize(limit, { maxSize: 50 });
      const key = "font-families-" + scope;
      const after = decodePageCursor(cursor, ["id"], key)?.id ?? "";
      if (after && !fontIdSchema.safeParse(after).success)
        throw new AppError("INVALID_CURSOR", "Cursor is invalid", 400);
      const items = this.db.fonts.families(userId, scope, after, limit + 1);
      const hasMore = items.length > limit;
      if (hasMore) items.pop();
      const last = items.at(-1);
      return {
        items,
        hasMore,
        nextCursor:
          hasMore && last ? encodePageCursor({ id: last.id }, key) : null,
      };
    });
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
      ({
        id,
        filename,
        version,
        licenseName,
        scope,
        state,
        size,
        faces,
        origin,
      }) => ({
        id,
        filename,
        version,
        licenseName,
        scope,
        state,
        size,
        family: faces[0]?.family ?? "",
        ...(includeFaces && {
          source:
            fontRegistrationEvidenceSchema.shape.origin.safeParse(origin).data,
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
    const actor = this.actor(userId);
    const font = this.db.fonts.inspect(userId, id);
    if (
      !this.actorInfo?.appRead ||
      this.actorInfo.id !== userId ||
      actor.role === "user" ||
      font.scope !== "private" ||
      font.state !== "ready"
    )
      return detail(font);
    const shareTerms: FontShareTerms[] = this.db.fonts
      .selectionFiles(userId, font, false)
      .map((file) =>
        fontShareTerms(file, this.db.fonts.rights(userId, file.id).share),
      );
    return { ...detail(font), shareTerms };
  }
  change(userId: string, id: string, action: "share" | "disable" | "delete") {
    this.db.transaction(() => {
      assertSourceWritable(this.db);
      const user = this.actor(userId);
      if (action === "share")
        assertDistinctFontFaces([this.db.fonts.inspect(userId, id)]);
      for (const member of this.db.fonts.change(user, id, action))
        this.audit(userId, member, action);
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
    {
      type: actor.type,
      id: actor.id,
      appRead: actor.type === "user" && action === "read",
    },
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
