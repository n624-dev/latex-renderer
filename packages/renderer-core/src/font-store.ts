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
import { join } from "node:path";
import {
  assertDistinctFontFaces,
  assertMinimumFreeStorage,
  assertSourceWritable,
  assertUserStorageQuota,
  openStorageDirectory,
  verifyStorageFile,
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
import { unpack, packHeader, maxHeader, invalidPack } from "./font-pack.js";
import { diagnoseFonts } from "./font-diagnosis.js";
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

// The caller supplies the authenticated user. Only the owner
// of a registration can publish it, after a fresh check of the admin role.
export class RendererFontStore {
  constructor(
    private readonly db: RendererDatabase,
    private readonly root: string,
    private readonly maxUserStorageBytes: number,
    private readonly minFreeStorageBytes: number,
    private readonly actorInfo?: { type: string; id: string },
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

  diagnose(userId: string, repair?: string) {
    return diagnoseFonts(
      this.db,
      this.root,
      repair,
      () => this.administrator(userId),
      (id) => this.audit(userId, id, "repair"),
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
      "SELECT 1 FROM font_versions WHERE id=? AND owner_user_id=? AND state='ready'",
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
    const checkWritable = () => {
      request.signal.throwIfAborted();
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
    const limit = maxFontBytes + maxHeader + 1;
    const large = () =>
      new AppError("FONT_TOO_LARGE", "Font exceeds 32 MiB", 413);
    if (length !== null && !/^\d{1,10}$/.test(length)) throw invalid();
    const bytes = length === null ? limit : Number(length);
    if (bytes > limit) throw large();
    const body = request.body;
    if (!body || !bytes) throw invalid();
    const footprint = {
      bytes,
      inodes: 1,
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
          assertMinimumFreeStorage(this.root, this.minFreeStorageBytes + bytes);
          // The exact metadata charge is checked atomically when publishing.
          assertUserStorageQuota(
            this.db,
            userId,
            this.maxUserStorageBytes,
            length === null ? 1 : Math.max(1, bytes - maxHeader - 1),
          );
          const path = join(workspace, "upload");
          const { received, sha256 } = await writeUploadBody(
            body,
            request.signal,
            path,
            {
              maxBytes: bytes,
              ...(length !== null && { claimedSize: bytes }),
              maxIntervals: 3,
              checkWritable,
              tooLarge: () => (bytes === limit ? large() : invalid()),
            },
          );
          checkWritable();
          if (length !== null && received !== bytes) throw invalid();
          const data = await readFile(path, { signal: request.signal });
          if (data.length !== received || sha256Hex(data) !== sha256)
            throw invalid();
          const lf = data.subarray(0, maxHeader + 1).indexOf(10);
          if (lf < 0) throw invalid();
          const font = data.subarray(lf + 1);
          if (font.length > maxFontBytes) throw large();
          if (pack)
            return this.publish(
              userId,
              unpack(data, lf),
              request.signal,
              true,
              checkWritable,
            );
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
          return this.publish(
            userId,
            [{ declaration, bytes: font }],
            request.signal,
            false,
            checkWritable,
          );
        },
      );
    } catch (error) {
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
    const [font] = await this.publish(userId, [
      { declaration, bytes: Buffer.from(input) },
    ]);
    if (!font) throw invalidPack();
    return font;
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
  ) {
    checkWritable();
    const files = inputs.map(({ declaration, bytes }) => {
      const filename = validate(declaration.filename, maxFontFilenameBytes);
      const declaredVersion = validate(declaration.version, 256);
      const licenseName = validate(declaration.licenseName, 256);
      const licenseText = validate(declaration.licenseText, 65536);
      const faces = JSON.stringify(inspectFont(filename, bytes));
      const sha256 = sha256Hex(bytes);
      const id = newId("font");
      const charge =
        bytes.length +
        Buffer.byteLength(
          faces + filename + licenseName + licenseText + declaredVersion,
        );
      return {
        bytes,
        row: {
          id,
          userId,
          version: declaredVersion,
          licenseName,
          licenseText,
          filename,
          faces,
          sha256,
          size: bytes.length,
          charge,
          ...(pack && { origin: "offline-pack" }),
        },
      };
    });
    const charge = files.reduce((sum, file) => sum + file.row.charge, 0);
    const directory = join(this.root, "fonts");
    await mkdir(directory, { recursive: true, mode: 0o770 });
    const handle = await openStorageDirectory(this.root, ["fonts"]);
    const path = `/proc/self/fd/${handle.fd}/`;
    try {
      this.db.transaction(() => {
        checkWritable();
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
      });
      for (const {
        bytes,
        row: { id, sha256 },
      } of files) {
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
          { size: bytes.length, sha256 },
          "Font",
        );
      }
      return this.db.transaction(() => {
        checkWritable();
        return files.map(({ row: { id } }) => {
          this.db.fonts.requireStaging(id);
          this.db.fonts.finish(id, "ready");
          this.audit(userId, id, pack ? "import" : "upload");
          return this.inspect(userId, id);
        });
      });
    } catch (error) {
      this.db.cleanupTransaction(() => {
        for (const { row } of files) this.db.fonts.finish(row.id, "deleting");
      });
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
