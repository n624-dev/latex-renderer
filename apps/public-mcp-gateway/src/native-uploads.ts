import { createHash, randomBytes } from "node:crypto";
import {
  ProtocolError,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  isActiveAuthorization,
  type ConnectionAuthorization,
  type ConnectionStore,
} from "./connections.js";
import { declaresFiles, filesExtension } from "./native-downloads.js";
import { DispatchFailure, type RendererDispatch } from "./renderer-dispatch.js";
import { isRecord } from "./relay-references.js";

const prefix = "/uploads/";
const targetMs = 20 * 60_000;
const stateMs = 60 * 60_000;
const intakeMs = 75_000;
const octets = "application/octet-stream";
const zipTypes = ["application/zip", "application/x-zip-compressed"];
const secretPattern = /^[A-Za-z0-9_-]{43}$/;

interface Upload {
  authorization: ConnectionAuthorization;
  argumentsHash: string;
  size: number;
  digest: string;
  target: string;
  targetUntil: number;
  expiresAt: number;
  local?: { uploadId: string; maxChunkBytes: number };
  stage: "pending" | "receiving" | "received" | "finalizing";
}

const localUpload = z.object({
  uploadId: z.string().regex(/^source_[a-f0-9]{32}$/),
  expectedBytes: z.number().int().positive(),
  receivedBytes: z.number().int().nonnegative(),
  maxChunkBytes: z
    .number()
    .int()
    .min(1)
    .max(512 * 1024),
  expiresAt: z.iso.datetime(),
});

export function createNativeUploads(options: {
  origin: string;
  store: Pick<ConnectionStore, "authorization" | "transport">;
  dispatch: RendererDispatch;
  maxBytes: number;
  maxFrameBytes: number;
  pending: number;
  concurrency: number;
  clock?: () => number;
}) {
  const now = options.clock ?? Date.now;
  const states = new Map<string, Upload>();
  const targets = new Map<string, Upload>();
  let receiving = 0;
  // The relay uses bounded JSON frames with base64 expansion and metadata.
  const frameChunkBytes = Math.floor(((options.maxFrameBytes - 4096) * 3) / 4);
  const schema = z.strictObject({
    file: z
      .strictObject({
        id: z.string().min(1).max(128),
        name: z.string().max(1024).optional(),
        mimeType: z.string().max(255),
        size: z.number().int().min(1).max(options.maxBytes),
        digest: z.strictObject({
          algorithm: z.literal("sha-256"),
          value: z.string().regex(secretPattern),
        }),
      })
      .meta({ "x-mcp-file": { accept: zipTypes, maxSize: options.maxBytes } }),
  });
  const title = "Import an attached TeX ZIP";
  const tool = {
    name: "import_attached_tex_zip",
    title,
    description: `Import one attached TeX ZIP as a Source (maximum ${options.maxBytes} bytes). Put TeX and supporting files in the ZIP. Use the returned source ID to render or save a Project.`,
    inputSchema: z.toJSONSchema(schema) as Tool["inputSchema"],
    annotations: {
      title,
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  } satisfies Tool;

  function forget(state: string, upload: Upload): void {
    states.delete(state);
    targets.delete(upload.target);
  }

  function cleanup(): void {
    for (const [state, upload] of states)
      if (upload.expiresAt <= now()) forget(state, upload);
  }

  function isCurrent(authorization: ConnectionAuthorization): boolean {
    const current = options.store.authorization(authorization.id);
    const transport = current && options.store.transport(current.transportId);
    return (
      !!current &&
      sameConnection(authorization, current) &&
      isActiveAuthorization(current, now()) &&
      current.scopes.includes("mcp:render") &&
      transport?.disabledAt === null
    );
  }

  async function call(
    authorization: ConnectionAuthorization,
    args: unknown,
    state: string | undefined,
    envelope: Record<string, unknown> | undefined,
    signal: AbortSignal,
  ): Promise<{ handshake: CallToolResult } | { reply: unknown }> {
    const input = schema.safeParse(args);
    const file = input.data?.file;
    const digest = Buffer.from(file?.digest.value ?? "", "base64url");
    if (
      !file ||
      (!zipTypes.includes(file.mimeType) && file.mimeType !== octets) ||
      digest.length !== 32 ||
      digest.toString("base64url") !== file.digest.value
    ) {
      if (state !== undefined) throw invalidState();
      return refusal(
        "Attach one nonempty TeX ZIP within the size limit and include its SHA-256.",
      );
    }
    if (!declaresFiles(envelope, "upload"))
      throw new ProtocolError(
        -32021,
        "This client cannot upload files to the connector.",
        {
          requiredCapabilities: {
            extensions: { [filesExtension]: { upload: {} } },
          },
        },
      );
    if (!authorization.scopes.includes("mcp:render"))
      throw new DispatchFailure("insufficient_scope");
    const argumentsHash = createHash("sha256")
      .update(JSON.stringify(input.data))
      .digest("hex");
    if (state !== undefined) {
      const upload = states.get(state);
      if (
        !upload ||
        upload.expiresAt <= now() ||
        !sameConnection(upload.authorization, authorization) ||
        !isCurrent(authorization) ||
        upload.argumentsHash !== argumentsHash ||
        upload.stage === "finalizing"
      )
        throw invalidState();
      if (upload.stage !== "received" || !upload.local)
        return refusal(
          "The complete ZIP did not arrive. Start a new attachment upload.",
        );
      upload.stage = "finalizing";
      try {
        const reply = await options.dispatch.call(
          authorization,
          {
            method: "tools/call",
            name: "finalize_source_upload",
            arguments: { uploadId: upload.local.uploadId },
          },
          signal,
        );
        if (body(reply)) forget(state, upload);
        return { reply };
      } finally {
        // The Renderer finalizes the same upload ID on retry after a lost reply.
        upload.stage = "received";
      }
    }

    cleanup();
    if (states.size >= options.pending)
      throw new DispatchFailure("gateway_busy");
    const profilePending = [...states.values()].filter(
      (upload) => upload.authorization.profileId === authorization.profileId,
    ).length;
    if (profilePending >= options.concurrency)
      throw new DispatchFailure("gateway_busy");
    if (
      frameChunkBytes < 1 ||
      authorization.expiresAt - now() < targetMs + intakeMs
    )
      return refusal(
        "The connection cannot issue an upload target. Check the connection and try again.",
      );
    const requestState = randomBytes(32).toString("base64url");
    const upload: Upload = {
      authorization,
      argumentsHash,
      size: file.size,
      digest: digest.toString("hex"),
      target: randomBytes(32).toString("base64url"),
      targetUntil: 0,
      expiresAt: now() + stateMs,
      stage: "pending",
    };
    states.set(requestState, upload);
    try {
      const reply = await options.dispatch.call(
        authorization,
        {
          method: "tools/call",
          name: "begin_source_upload",
          arguments: {
            expectedBytes: upload.size,
            sha256: upload.digest,
            nativeAttachment: true,
          },
        },
        signal,
      );
      const reservation = localUpload.safeParse(body(reply)?.upload);
      if (
        !reservation.success ||
        reservation.data.expectedBytes !== upload.size ||
        Date.parse(reservation.data.expiresAt) < now() + stateMs
      ) {
        forget(requestState, upload);
        return refusal(
          "The Renderer could not reserve space for this ZIP. Check its quota, upload limit and version.",
        );
      }
      upload.local = reservation.data;
      upload.targetUntil = now() + targetMs;
      upload.expiresAt = now() + stateMs;
      targets.set(upload.target, upload);
    } catch (error) {
      forget(requestState, upload);
      throw error;
    }
    const handshake = {
      resultType: "upload_required",
      content: [],
      requestState,
      uploads: [
        {
          fileId: file.id,
          url: new URL(prefix + upload.target, options.origin).href,
          headers: { "Content-Type": octets },
          credentials: "omit",
        },
      ],
    };
    return { handshake };
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const path = new URL(request.url).pathname;
    if (!path.startsWith(prefix)) return undefined;
    const target = path.slice(prefix.length);
    const upload = secretPattern.test(target) ? targets.get(target) : undefined;
    if (request.method !== "PUT") return new Response(null, { status: 405 });
    if (!upload?.local || upload.targetUntil <= now())
      return new Response(null, { status: 404 });
    if (!isCurrent(upload.authorization))
      return new Response(null, { status: 404 });
    if (upload.stage !== "pending") return new Response(null, { status: 409 });
    if (receiving >= options.concurrency)
      return new Response(null, { status: 503 });
    if (
      !request.body ||
      request.headers.get("Content-Type") !== octets ||
      request.headers.has("Content-Encoding") ||
      request.headers.get("Content-Length") !== String(upload.size)
    )
      return new Response(null, { status: 400 });

    upload.stage = "receiving";
    receiving++;
    const { uploadId, maxChunkBytes } = upload.local;
    const { authorization, size } = upload;
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(intakeMs),
    ]);
    const reader = request.body.getReader();
    const cancel = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", cancel, { once: true });
    const chunk = Buffer.allocUnsafe(
      Math.min(frameChunkBytes, maxChunkBytes, upload.size),
    );
    const hash = createHash("sha256");
    let offset = 0;
    let used = 0;

    async function append(): Promise<void> {
      signal.throwIfAborted();
      if (!isCurrent(authorization))
        throw new DispatchFailure("connection_revoked");
      const reply = await options.dispatch.call(
        authorization,
        {
          method: "tools/call",
          name: "upload_source_chunk",
          arguments: {
            uploadId,
            offset,
            base64: chunk.subarray(0, used).toString("base64"),
          },
        },
        signal,
      );
      const progress = localUpload.safeParse(body(reply)?.upload);
      if (
        !progress.success ||
        progress.data.uploadId !== uploadId ||
        progress.data.expectedBytes !== size ||
        progress.data.receivedBytes < offset + used
      )
        throw new DispatchFailure("renderer_unavailable");
      offset += used;
      used = 0;
    }

    try {
      for (;;) {
        signal.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        if (offset + used + value.byteLength > upload.size)
          return new Response(null, { status: 413 });
        hash.update(value);
        for (let index = 0; index < value.byteLength;) {
          const count = Math.min(chunk.length - used, value.byteLength - index);
          chunk.set(value.subarray(index, index + count), used);
          used += count;
          index += count;
          if (used === chunk.length && offset + used < upload.size)
            await append();
        }
      }
      signal.throwIfAborted();
      if (offset + used !== upload.size || hash.digest("hex") !== upload.digest)
        return new Response(null, { status: 422 });
      // Leave the final chunk uncommitted until the full request is verified.
      await append();
      upload.stage = "received";
      targets.delete(target);
      return new Response(null, { status: 204 });
    } catch {
      return new Response(null, { status: 503 });
    } finally {
      if (upload.stage === "receiving") upload.stage = "pending";
      receiving--;
      signal.removeEventListener("abort", cancel);
      cancel();
      reader.releaseLock();
    }
  }

  return { tool, call, handle, cleanup };
}

function sameConnection(
  a: ConnectionAuthorization,
  b: ConnectionAuthorization,
): boolean {
  return (
    a.id === b.id &&
    a.profileId === b.profileId &&
    a.instanceId === b.instanceId &&
    a.transportId === b.transportId &&
    a.localGrantId === b.localGrantId
  );
}

function body(reply: unknown): Record<string, unknown> | undefined {
  const result = isRecord(reply) ? reply.result : undefined;
  const content = isRecord(result) ? result.structuredContent : undefined;
  return isRecord(content) &&
    content.success === true &&
    isRecord(content.result)
    ? content.result
    : undefined;
}

function invalidState(): ProtocolError {
  return new ProtocolError(
    -32602,
    "Invalid or expired attachment upload state.",
  );
}

function refusal(message: string): { handshake: CallToolResult } {
  return {
    handshake: { isError: true, content: [{ type: "text", text: message }] },
  };
}
