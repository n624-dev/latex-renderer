import type { ReplyAccount } from "./dispatch-capacity.js";
import { createHash, randomUUID } from "node:crypto";
import {
  attachmentChunkBytes,
  attachmentReadSchema,
  type RendererRelayOperation,
} from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import {
  attachmentOrigins,
  attachmentTimeoutMs,
  openAttachment,
  type AttachmentFormat,
} from "@latex-renderer/shared/attachment-download";
import type { RelayRpc } from "@latex-renderer/shared/relay-rpc";
import {
  isActiveAuthorization,
  type ConnectionAuthorization,
  type ConnectionStore,
} from "./connections.js";
import { DispatchFailure } from "./renderer-dispatch.js";

export const defaultAttachmentOrigin = "https://files.oaiusercontent.com";

interface Transfer {
  rpc: RelayRpc;
  read(
    payload: unknown,
    signal: AbortSignal,
    drain: () => Promise<void>,
  ): Promise<unknown>;
}

/** One active call per transport. Handles exist only during that call on that socket. */
export class AttachmentRelay {
  readonly #active = new Map<string, Transfer>();
  readonly #origins: ReadonlySet<string>;

  constructor(
    private readonly store: ConnectionStore,
    private readonly capacity: number,
    private readonly maxBytes: number,
    origins = defaultAttachmentOrigin,
    private readonly gatewayOrigin?: string,
    private readonly timeoutMs = attachmentTimeoutMs,
  ) {
    this.#origins = attachmentOrigins(origins, "GATEWAY_FILE_ORIGINS");
  }

  get enabled() {
    return this.#origins.size > 0;
  }

  read(
    transportId: string,
    rpc: RelayRpc,
    payload: unknown,
    signal: AbortSignal,
    drain: () => Promise<void>,
  ) {
    const transfer = this.#active.get(transportId);
    if (transfer?.rpc !== rpc) throw new Error("No active attachment call");
    return transfer.read(payload, signal, drain);
  }

  begin(
    authorization: ConnectionAuthorization,
    rpc: RelayRpc,
    operation: Extract<RendererRelayOperation, { method: "tools/call" }>,
    signal: AbortSignal,
    reply?: ReplyAccount,
  ) {
    const { transportId } = authorization;
    if (!authorization.scopes.includes("mcp:render"))
      throw new DispatchFailure("insufficient_scope");
    if (this.#active.size >= this.capacity || this.#active.has(transportId))
      throw new DispatchFailure("gateway_busy");

    const sources = new Map<string, string>();
    const bind = (file: unknown) => {
      if (
        !file ||
        typeof file !== "object" ||
        !("download_url" in file) ||
        typeof file.download_url !== "string"
      )
        throw new DispatchFailure("invalid_operation");
      const handle = randomUUID();
      sources.set(handle, file.download_url);
      return { ...file, download_url: handle };
    };
    const args = operation.arguments;
    const format: AttachmentFormat =
      operation.name === "request_attached_pdf_inspection"
        ? "PDF"
        : args.file
          ? "ZIP"
          : "loose";
    const files =
      format === "loose" && Array.isArray(args.files)
        ? { files: args.files.map(bind) }
        : { file: bind(args.file) };
    const stop = new AbortController();
    const buffers = reply?.streamBuffer();
    const encoded = reply?.streamBuffer();
    let remaining = this.maxBytes;
    let deadline: AbortSignal | undefined;
    let pendingLookup: Promise<unknown> | undefined;
    let reading = false;
    let delivered = false;
    let current:
      | {
          handle: string;
          offset: number;
          hash: ReturnType<typeof createHash>;
          chunks: AsyncGenerator<Buffer>;
        }
      | undefined;

    const authorized = () => {
      const active = this.store.authorization(authorization.id);
      return (
        active &&
        isActiveAuthorization(active, Date.now()) &&
        active.instanceId === authorization.instanceId &&
        active.profileId === authorization.profileId &&
        active.transportId === transportId &&
        active.localGrantId === authorization.localGrantId &&
        active.scopes.includes("mcp:render") &&
        this.store.transport(transportId)?.disabledAt === null
      );
    };

    const read: Transfer["read"] = async (payload, cancel, drain) => {
      const { handle, offset, maxBytes } = attachmentReadSchema.parse(payload);
      if (
        !authorized() ||
        reading ||
        (current
          ? handle !== current.handle || offset !== current.offset
          : !sources.has(handle) || offset !== 0)
      )
        throw new Error("Attachment read is unavailable");

      reading = true;
      const abort = () => stop.abort();
      if (cancel.aborted) abort();
      else cancel.addEventListener("abort", abort, { once: true });
      try {
        deadline ??= AbortSignal.any([
          signal,
          stop.signal,
          AbortSignal.timeout(this.timeoutMs),
        ]);
        // Validate and claim the single reader before waiting for output.
        await drain();
        encoded?.resize(0);
        deadline.throwIfAborted();
        if (!current) {
          const source = sources.get(handle);
          if (!source) throw new Error("Missing attachment");
          sources.delete(handle);
          const stream = await openAttachment(
            source,
            this.#origins,
            Math.min(maxBytes, remaining),
            format,
            deadline,
            "relay",
            (pending) => {
              pendingLookup = pending;
            },
            [
              ...(this.gatewayOrigin ? [this.gatewayOrigin] : []),
              ...this.store.rendererUrls(authorization.instanceId),
            ],
          );
          current = {
            handle,
            offset,
            hash: createHash("sha256"),
            chunks: frames(stream, buffers?.resize),
          };
        }
        const next = await current.chunks.next();
        await drain();
        deadline.throwIfAborted();
        // The route may have changed while the source was sending this chunk.
        if (!authorized()) throw new Error("Attachment read is unavailable");
        if (next.done) {
          const sha256 = current.hash.digest("hex");
          buffers?.resize(0);
          current = undefined;
          delivered = sources.size === 0;
          return { size: offset, sha256 };
        }
        current.hash.update(next.value);
        current.offset += next.value.length;
        remaining -= next.value.length;
        const data = next.value.toString("base64");
        encoded?.resize(data.length);
        return { offset, data };
      } catch (error) {
        stop.abort();
        return {
          error:
            error instanceof AppError ? error.code : "ATTACHMENT_UNAVAILABLE",
        };
      } finally {
        cancel.removeEventListener("abort", abort);
        reading = false;
      }
    };
    this.#active.set(transportId, { rpc, read });
    return {
      operation: { ...operation, arguments: { ...args, ...files } },
      delivered: () => delivered,
      close: () => {
        stop.abort();
        buffers?.release();
        encoded?.release();
        sources.clear();
        // The OS resolver may still occupy a worker after the call ends.
        const release = () => this.#active.delete(transportId);
        if (pendingLookup) void pendingLookup.then(release, release);
        else release();
      },
    };
  }
}

// Coalesce small TLS records into one bounded reply per pull.
async function* frames(
  stream: AsyncGenerator<Buffer>,
  resize?: (bytes: number) => void,
) {
  resize?.(attachmentChunkBytes);
  let buffer = Buffer.allocUnsafe(attachmentChunkBytes);
  let used = 0;
  for await (const part of stream) {
    resize?.(attachmentChunkBytes + part.length);
    let start = 0;
    while (start < part.length) {
      const copied = part.copy(buffer, used, start);
      used += copied;
      start += copied;
      if (used === buffer.length) {
        yield buffer;
        buffer = Buffer.allocUnsafe(attachmentChunkBytes);
        used = 0;
      }
    }
    resize?.(attachmentChunkBytes);
  }
  if (used) yield buffer.subarray(0, used);
}
