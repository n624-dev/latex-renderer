import { busy } from "./dispatch-capacity.js";
import { recordCapacity } from "./request-context.js";
import { browserMessages } from "./browser-messages.js";
import { localizedDiagnostic } from "@latex-renderer/shared/diagnostic-locale";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { lockdownResponse } from "@latex-renderer/shared";
import {
  compactMcpSchema,
  mcpInputError,
  mcpParseOptions,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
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
import {
  DispatchFailure,
  invalidOperation,
  type RendererDispatch,
} from "./renderer-dispatch.js";
import { isRecord } from "./relay-references.js";

export function nativeUploadPolicy(env: NodeJS.ProcessEnv) {
  const mode = env.GATEWAY_NATIVE_UPLOADS ?? "off";
  const list = env.GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS ?? "";
  if (mode !== "off" && mode !== "test" && mode !== "on")
    throw new Error("GATEWAY_NATIVE_UPLOADS must be off, test or on");
  const ids = list ? list.split(",") : [];
  const profiles = new Set(ids);
  if (
    mode === "test"
      ? !ids.length ||
        profiles.size !== ids.length ||
        ids.some((id) => !/^profile_[0-9a-f]{32}$/.test(id))
      : list !== ""
  )
    throw new Error(
      "GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS must be a comma-separated list of distinct profile_ IDs with 32 lowercase hex digits for GATEWAY_NATIVE_UPLOADS=test, empty for off or on",
    );
  return (profileId: string) => mode === "on" || profiles.has(profileId);
}

const prefix = "/uploads/";
const minute = 60_000;
const intakeMs = 75_000;
const octets = "application/octet-stream";
const secret = /^[A-Za-z0-9_-]{43}$/;
const zipTypes = ["application/zip", "application/x-zip-compressed"];
const pdfTypes = ["application/pdf"];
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
type Reservation = z.infer<typeof localUpload>;

interface Target {
  token: string;
  fileId: string;
  fileName?: string | undefined;
  size: number;
  digest: string;
  local: Reservation;
  stage: "pending" | "receiving" | "received";
}

interface Upload {
  authorization: ConnectionAuthorization;
  argumentsHash: string;
  targetUntil: number;
  expiresAt: number;
  targets: Target[];
  finalizing: boolean;
  completion?: Buffer;
  completionUnavailable?: boolean;
  rejected?: boolean;
}

function structuredReply(reply: unknown) {
  const result = isRecord(reply) ? reply.result : undefined;
  const content = isRecord(result) ? result.structuredContent : undefined;
  return isRecord(content) ? content : undefined;
}

function uploadProgress(reply: unknown) {
  const body = structuredReply(reply);
  return localUpload.safeParse(
    body?.success === true && isRecord(body.result)
      ? body.result.upload
      : undefined,
  ).data;
}

function refusal(message: string): CallToolResult {
  return {
    resultType: "complete",
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

function invalidState(locale: DisplayLocale): never {
  throw new ProtocolError(-32602, browserMessages[locale].stateInvalid);
}

export function createNativeUploads(options: {
  origin: string;
  store: Pick<ConnectionStore, "authorization" | "transport">;
  dispatch: RendererDispatch;
  maxBytes: number;
  maxFrameBytes: number;
  pending: number;
  concurrency: number;
  cacheBytes?: number;
  clock?: () => number;
}) {
  const now = options.clock ?? Date.now;
  const states = new Map<string, Upload>();
  const targets = new Map<string, { upload: Upload; target: Target }>();
  let receiving = 0;
  // Allow for base64 expansion and relay envelope fields.
  const frameChunkBytes = Math.floor(((options.maxFrameBytes - 4096) * 3) / 4);
  const file = (maxBytes: number, accept: string[]) =>
    z
      .strictObject({
        id: z.string().min(1).max(128),
        name: z.string().max(1024).optional(),
        mimeType: z.string().max(255),
        size: z.number().int().min(1).max(maxBytes),
        digest: z.strictObject({
          algorithm: z.literal("sha-256"),
          value: z.string().regex(secret),
        }),
      })
      .meta({ "x-mcp-file": { accept, maxSize: maxBytes } });
  const pdfMax = Math.min(options.maxBytes, 20 * 1024 ** 2);
  const definitions = {
    import_attached_tex_zip: {
      title: "Import an attached TeX ZIP",
      description: `Imports one attached TeX ZIP (up to ${options.maxBytes} bytes) as a Source.`,
      schema: z.strictObject({ file: file(options.maxBytes, zipTypes) }),
      operation: "finalize_source_upload",
    },
    import_attached_source_files: {
      title: "Import attached Source files",
      description: `Imports up to 10 nonempty TeX and supporting files (up to ${options.maxBytes} bytes total). The paths array overrides names in attachment order. Multiple TeX files require entrypoint.`,
      schema: z.strictObject({
        files: z
          .array(file(options.maxBytes, ["*/*"]))
          .min(1)
          .max(10),
        paths: z.array(z.string().min(1).max(1024)).min(1).max(10).optional(),
        entrypoint: z.string().min(1).max(1024).optional(),
      }),
      operation: "import_source_attachment",
    },
    inspect_attached_pdf: {
      title: "Inspect an attached PDF",
      description: `Queues inspection of one PDF (up to ${pdfMax} bytes). get_attached_pdf_inspection identifies results by upload ID and digest.`,
      schema: z.strictObject({ file: file(pdfMax, pdfTypes) }),
      operation: "request_attached_pdf_inspection",
    },
  } as const;
  const tools = Object.entries(definitions).map(
    ([name, definition]) =>
      ({
        name,
        title: definition.title,
        description: definition.description,
        inputSchema: compactMcpSchema(
          z.toJSONSchema(definition.schema),
        ) as Tool["inputSchema"],
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      }) satisfies Tool,
  );

  function definition(name: string) {
    return Object.hasOwn(definitions, name)
      ? definitions[name as keyof typeof definitions]
      : undefined;
  }

  function forget(state: string, upload: Upload) {
    states.delete(state);
    for (const target of upload.targets) targets.delete(target.token);
  }

  function cleanup() {
    for (const [state, upload] of states)
      if (upload.expiresAt <= now()) forget(state, upload);
  }

  function currentAuthorization(authorization: ConnectionAuthorization) {
    const current = options.store.authorization(authorization.id);
    return current &&
      current.id === authorization.id &&
      current.profileId === authorization.profileId &&
      current.instanceId === authorization.instanceId &&
      isActiveAuthorization(current, now()) &&
      current.scopes.includes("mcp:render") &&
      options.store.transport(current.transportId)?.disabledAt === null
      ? current
      : undefined;
  }

  function isCurrent(authorization: ConnectionAuthorization) {
    const current = currentAuthorization(authorization);
    return (
      current?.transportId === authorization.transportId &&
      current.localGrantId === authorization.localGrantId
    );
  }

  function matchingUpload(
    state: string,
    authorization: ConnectionAuthorization,
    argumentsHash: string,
  ) {
    const upload = states.get(state);
    if (
      upload &&
      upload.targetUntil &&
      upload.expiresAt > now() &&
      !upload.rejected &&
      upload.authorization.id === authorization.id &&
      upload.argumentsHash === argumentsHash &&
      upload.authorization.instanceId === authorization.instanceId &&
      upload.authorization.profileId === authorization.profileId &&
      isCurrent(authorization)
    )
      return upload;
    return undefined;
  }

  function hashArguments(name: string, input: unknown) {
    return createHash("sha256")
      .update(JSON.stringify([name, input]))
      .digest("hex");
  }

  function canResume(
    state: unknown,
    authorization: ConnectionAuthorization,
    name: string,
    args: unknown,
  ) {
    if (typeof state !== "string" || !states.has(state)) return false;
    const parsed = definition(name)?.schema.safeParse(args, mcpParseOptions);
    return (
      !!parsed?.success &&
      !!matchingUpload(state, authorization, hashArguments(name, parsed.data))
    );
  }

  async function call(
    name: string,
    authorization: ConnectionAuthorization,
    args: unknown,
    state: string | undefined,
    envelope: Record<string, unknown> | undefined,
    signal: AbortSignal,
    formatReply: (reply: unknown) => CallToolResult | Promise<CallToolResult>,
    locale: DisplayLocale = "en",
  ): Promise<CallToolResult> {
    const messages = browserMessages[locale];
    const tool = definition(name);
    if (!tool) throw new DispatchFailure("invalid_operation");
    const parsed = tool.schema.safeParse(args ?? {}, mcpParseOptions);
    if (!parsed.success) {
      if (state !== undefined) invalidState(locale);
      return {
        resultType: "complete",
        ...invalidOperation(
          mcpInputError(
            parsed.error.issues,
            args ?? {},
            locale === "en"
              ? undefined
              : (message) => localizedDiagnostic(message, locale),
          ),
        ),
      };
    }
    const input = parsed.data;
    if (!declaresFiles(envelope, "upload"))
      throw new ProtocolError(-32021, messages.clientUpload, {
        requiredCapabilities: {
          extensions: { [filesExtension]: { upload: {} } },
        },
      });
    if (!authorization.scopes.includes("mcp:render"))
      throw new DispatchFailure("insufficient_scope");
    const files = "files" in input ? input.files : [input.file];
    const allowedTypes = name === "inspect_attached_pdf" ? pdfTypes : zipTypes;
    if (
      new Set(files.map(({ id }) => id)).size !== files.length ||
      files.reduce((bytes, file) => bytes + file.size, 0) > options.maxBytes ||
      files.some(
        ({ digest, mimeType }) =>
          Buffer.from(digest.value, "base64url").toString("base64url") !==
            digest.value ||
          (!("files" in input) &&
            mimeType !== octets &&
            !allowedTypes.includes(mimeType)),
      ) ||
      ("files" in input &&
        (input.paths
          ? input.paths.length !== files.length
          : files.some(({ name }) => !name)))
    ) {
      if (state !== undefined) invalidState(locale);
      return {
        resultType: "complete",
        ...invalidOperation(messages.checkFiles),
      };
    }

    const argumentsHash = hashArguments(name, input);
    if (state !== undefined) {
      const upload = matchingUpload(state, authorization, argumentsHash);
      if (!upload) invalidState(locale);
      if (upload.finalizing) throw busy("upload");
      if (upload.completionUnavailable)
        throw new DispatchFailure("outcome_unknown");
      const completion = upload.completion;
      if (completion)
        return options.dispatch.cached(
          authorization,
          signal,
          () => {
            if (upload.expiresAt <= now() || !isCurrent(authorization))
              invalidState(locale);
            return JSON.parse(completion.toString("utf8")) as CallToolResult;
          },
          completion.length,
        );
      if (upload.targets.some(({ stage }) => stage !== "received"))
        return refusal(messages.incomplete);
      const staged = upload.targets.map(({ local, fileName }) => ({
        file_id: local.uploadId,
        file_name: fileName,
      }));
      const idempotencyKey = createHash("sha256").update(state).digest("hex");
      // Keep live receipts. A concurrent completion may fill the cache
      // during the write, so remember that outcome without replaying it.
      cleanup();
      const cached = () =>
        [...states.values()].reduce(
          (sum, item) => sum + (item.completion?.length ?? 0),
          0,
        );
      if (options.cacheBytes && cached() >= options.cacheBytes)
        throw busy("upload");
      upload.finalizing = true;
      try {
        const reply = await options.dispatch.call(
          authorization,
          {
            method: "tools/call",
            name: tool.operation,
            arguments:
              "files" in input
                ? {
                    stagedFiles: staged,
                    paths: input.paths,
                    entrypoint: input.entrypoint,
                    idempotencyKey,
                  }
                : tool.operation === "request_attached_pdf_inspection"
                  ? { stagedFile: staged[0], idempotencyKey }
                  : { uploadId: upload.targets[0]?.local.uploadId },
          },
          signal,
        );
        const body = structuredReply(reply);
        const status = isRecord(body?.error) ? body.error.status : undefined;
        const result = await formatReply(reply);
        if (body?.success === true && result.isError !== true) {
          const wire = Buffer.from(JSON.stringify(result));
          if (
            options.cacheBytes &&
            (wire.length > options.maxFrameBytes ||
              cached() + wire.length > options.cacheBytes)
          )
            upload.completionUnavailable = true;
          else upload.completion = wire;
        } else if (
          status === 400 ||
          status === 404 ||
          status === 410 ||
          status === 422
        )
          upload.rejected = true;
        return result;
      } finally {
        upload.finalizing = false;
      }
    }

    cleanup();
    if (
      states.size >= options.pending ||
      [...states.values()].filter(
        (upload) =>
          !upload.completion &&
          !upload.completionUnavailable &&
          !upload.rejected &&
          upload.authorization.profileId === authorization.profileId,
      ).length >= options.concurrency
    )
      throw busy("upload");
    const targetMs = (files.length > 1 ? 75 : 20) * minute;
    if (
      frameChunkBytes < 1 ||
      authorization.expiresAt - now() < targetMs + intakeMs
    )
      return refusal(messages.checkConnection);

    const requestState = randomBytes(32).toString("base64url");
    const upload: Upload = {
      authorization,
      argumentsHash,
      targetUntil: 0,
      expiresAt: now() + minute,
      targets: [],
      finalizing: false,
    };
    states.set(requestState, upload);
    try {
      const reservations = files.map((file) => ({
        expectedBytes: file.size,
        sha256: Buffer.from(file.digest.value, "base64url").toString("hex"),
      }));
      const single = reservations.length === 1;
      const reply = await options.dispatch.call(
        authorization,
        {
          method: "tools/call",
          name: "begin_source_upload",
          arguments: single
            ? { ...reservations[0], nativeAttachment: true }
            : { nativeAttachments: reservations },
        },
        signal,
      );
      const body = structuredReply(reply);
      const locals = z
        .array(localUpload)
        .max(10)
        .safeParse(
          body?.success === true && isRecord(body.result)
            ? single
              ? [body.result.upload]
              : body.result.uploads
            : undefined,
        ).data;
      if (
        !locals ||
        locals.length !== files.length ||
        locals.some(
          (local, index) =>
            local.expectedBytes !== files[index]?.size ||
            local.receivedBytes !== 0,
        )
      ) {
        forget(requestState, upload);
        return refusal(messages.space);
      }
      for (const [index, local] of locals.entries()) {
        const file = files[index];
        const reservation = reservations[index];
        if (!file || !reservation)
          throw new DispatchFailure("renderer_unavailable");
        upload.targets.push({
          token: randomBytes(32).toString("base64url"),
          fileId: file.id,
          fileName: file.name,
          size: file.size,
          digest: reservation.sha256,
          local,
          stage: "pending",
        });
      }
      if (
        states.get(requestState) !== upload ||
        !isCurrent(authorization) ||
        authorization.expiresAt - now() < targetMs + intakeMs
      )
        throw new DispatchFailure("operation_expired");
      upload.targetUntil = now() + targetMs;
      upload.expiresAt = upload.targetUntil + 5 * minute;
      if (
        upload.targets.some(
          ({ local }) => Date.parse(local.expiresAt) < upload.expiresAt,
        )
      )
        throw new DispatchFailure("renderer_upgrade_required");
      for (const target of upload.targets)
        targets.set(target.token, { upload, target });
      return {
        resultType: "upload_required",
        content: [],
        requestState,
        uploads: upload.targets.map(({ token, fileId }) => ({
          fileId,
          url: new URL(prefix + token, options.origin).href,
          headers: { "Content-Type": octets },
          credentials: "omit",
        })),
      };
    } catch (error) {
      forget(requestState, upload);
      throw error;
    }
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const path = new URL(request.url).pathname;
    if (!path.startsWith(prefix)) return undefined;
    const match = targets.get(path.slice(prefix.length));
    if (request.method !== "PUT") return new Response(null, { status: 405 });
    if (
      !match ||
      match.upload.targetUntil <= now() ||
      !currentAuthorization(match.upload.authorization)
    )
      return new Response(null, { status: 404 });
    const {
      upload: { authorization },
      target,
    } = match;
    if (target.stage === "receiving")
      return new Response(null, { status: 409 });
    if (receiving >= options.concurrency) {
      recordCapacity({ capacityRefusal: "upload" });
      return new Response(null, { status: 503 });
    }
    if (
      !request.body ||
      request.headers.get("Content-Type") !== octets ||
      request.headers.has("Content-Encoding") ||
      request.headers.get("Content-Length") !== String(target.size)
    )
      return new Response(null, { status: 400 });

    const received = target.stage === "received";
    receiving++;
    if (!received) target.stage = "receiving";
    const stop = new AbortController();
    const signal = AbortSignal.any([
      request.signal,
      options.dispatch.shutdownSignal,
      stop.signal,
      AbortSignal.timeout(intakeMs),
    ]);
    const reader = request.body.getReader();
    const cancel = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", cancel, { once: true });
    const { uploadId, maxChunkBytes } = target.local;
    const chunk = Buffer.alloc(
      received ? 0 : Math.min(frameChunkBytes, maxChunkBytes, target.size),
    );
    const buffers = options.dispatch.streamBuffer(authorization.profileId);
    let inputBytes = 0;
    buffers.resize(chunk.length);
    const hash = createHash("sha256");
    let offset = 0;
    let used = 0;

    async function append() {
      // Dispatch resolves the current route and intersects its scopes with the original token.
      const base64 = chunk.subarray(0, used).toString("base64");
      buffers.resize(chunk.length + inputBytes + base64.length);
      const progress = uploadProgress(
        await options.dispatch.whenAvailable(
          signal,
          async () => {
            // A poll must not take the last dispatch slot from its own chunk.
            if (watch.pending) await watch.pending;
            signal.throwIfAborted();
            if (!currentAuthorization(authorization))
              throw new DispatchFailure("connection_revoked");
            return options.dispatch.call(
              authorization,
              {
                method: "tools/call",
                name: "upload_source_chunk",
                arguments: {
                  uploadId,
                  offset,
                  base64,
                },
              },
              signal,
              buffers,
            );
          },
          Infinity,
        ),
      );
      buffers.resize(chunk.length + inputBytes);
      if (
        !progress ||
        progress.uploadId !== uploadId ||
        progress.expectedBytes !== target.size ||
        progress.receivedBytes < offset + used ||
        progress.receivedBytes > target.size
      )
        throw new DispatchFailure("renderer_unavailable");
      offset += used;
      used = 0;
    }

    const watch = options.dispatch.watch(
      authorization,
      signal,
      () => stop.abort(),
      buffers,
    );
    try {
      await watch.check();
      for (;;) {
        signal.throwIfAborted();
        inputBytes = 0;
        buffers.resize(chunk.length);
        const { value, done } = await reader.read();
        if (done) break;
        inputBytes = value.byteLength;
        buffers.resize(chunk.length + inputBytes);
        if (offset + used + value.byteLength > target.size)
          return new Response(null, { status: 413 });
        hash.update(value);
        if (received) {
          offset += value.byteLength;
          continue;
        }
        for (let index = 0; index < value.byteLength;) {
          const count = Math.min(chunk.length - used, value.byteLength - index);
          chunk.set(value.subarray(index, index + count), used);
          used += count;
          index += count;
          if (used === chunk.length && offset + used < target.size)
            await append();
        }
      }
      signal.throwIfAborted();
      if (offset + used !== target.size)
        return new Response(null, { status: 422 });
      if (hash.digest("hex") !== target.digest)
        return new Response(null, { status: 422 });
      // Never commit the final offset before the full body matches its digest.
      await watch.check();
      if (!received) await append();
      signal.throwIfAborted();
      target.stage = "received";
      if (!currentAuthorization(authorization))
        return new Response(null, { status: 404 });
      return new Response(null, { status: 204 });
    } catch (error) {
      if (
        stop.signal.aborted ||
        (error instanceof DispatchFailure && error.code === "LOCKDOWN")
      )
        return lockdownResponse();
      return new Response(null, { status: 503 });
    } finally {
      buffers.release();
      watch.close();
      if (target.stage === "receiving") target.stage = "pending";
      receiving--;
      signal.removeEventListener("abort", cancel);
      cancel();
      reader.releaseLock();
    }
  }

  return { tools, definition, canResume, call, handle, cleanup };
}
