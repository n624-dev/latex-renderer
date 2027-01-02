import type { ReplyAccount } from "./dispatch-capacity.js";
import { randomUUID } from "node:crypto";
import {
  attachmentDisposition,
  lockdownResponse,
} from "@latex-renderer/shared";
import { handoff, recordCapacity } from "./request-context.js";
import { HttpsResponseError } from "./https-json.js";
import {
  rendererRelayDownloadChunkSchema,
  rendererRelayDownloadTargetSchema,
  rendererRelayVersion,
  staleExportDescriptor,
  staleJobArchiveDescriptor,
  type RendererRelayDownloadRequest,
  type RendererRelayDownloadTarget,
} from "@latex-renderer/contracts";
import {
  isActiveAuthorization,
  type ConnectionAuthorization,
  type ConnectionStore,
  type ConnectionTransport,
} from "./connections.js";
import {
  RelayReferences,
  isRecord,
  maxPublicReferenceLength,
} from "./relay-references.js";
import { DispatchFailure, type RendererDispatch } from "./renderer-dispatch.js";

export const downloadLinkLifetimeMs = 10 * 60_000;
export interface BrowserDownloadLink {
  url: string;
  linkExpiresAt: string;
}

const chunkBytes = 512 * 1024;
const prefix = "/downloads/";
const browserPrefix = "/oauth/downloads/";

export function downloadMimeType(target: RendererRelayDownloadTarget) {
  if (target.kind === "source" || target.kind === "job_archive")
    return "application/zip";
  if (target.kind === "one_off_source")
    return target.path === undefined
      ? "application/zip"
      : "application/octet-stream";
  if (target.kind === "production") return "application/json";
  return target.path === "result.pdf" ? "application/pdf" : "image/png";
}

export function createDownloads(options: {
  origin: string;
  references: RelayReferences;
  store: Pick<ConnectionStore, "authorization" | "transport">;
  maxBytes: number;
  capacity: number;
  approveBrowser?: (
    request: Request,
    authorizationId: string,
  ) => ConnectionAuthorization | undefined;
  dispatch?: RendererDispatch;
  lifetimeMs?: number;
  clock?: () => number;
  pull: (
    auth: ConnectionAuthorization,
    transport: ConnectionTransport,
    request: RendererRelayDownloadRequest,
    signal: AbortSignal,
    account?: ReplyAccount,
  ) => Promise<unknown>;
}) {
  const now = options.clock ?? Date.now;
  const lifetimeMs = options.lifetimeMs ?? downloadLinkLifetimeMs;
  let active = 0;

  function issue(
    auth: ConnectionAuthorization,
    target: RendererRelayDownloadTarget,
    browser: boolean,
  ): BrowserDownloadLink | undefined {
    if (!auth.scopes.includes("mcp:read")) return undefined;
    const expires = now() + lifetimeMs;
    const ticket = options.references.seal(
      auth,
      downloadPurpose(auth, browser),
      JSON.stringify({ target, expires }),
    );
    // A very long Source path does not fit a link. The whole ZIP still does.
    if (ticket.length > maxPublicReferenceLength) return undefined;
    return {
      url: new URL(
        `${browser ? browserPrefix : prefix}${auth.id}/${ticket}`,
        options.origin,
      ).href,
      linkExpiresAt: new Date(expires).toISOString(),
    };
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const { pathname } = new URL(request.url);
    const browser = pathname.startsWith(browserPrefix);
    if (!browser && !pathname.startsWith(prefix)) return undefined;
    if (request.method !== "GET" && request.method !== "HEAD")
      return response(405, { Allow: "GET, HEAD" });
    const [id, ticket, ...extra] = pathname
      .slice((browser ? browserPrefix : prefix).length)
      .split("/");
    const auth =
      id && /^authorization_[a-f0-9]{32}$/.test(id)
        ? browser
          ? options.approveBrowser?.(request, id)
          : options.store.authorization(id)
        : undefined;
    if (!auth || !ticket || extra.length || !isActiveAuthorization(auth, now()))
      return response(404);
    let target: RendererRelayDownloadTarget, expires: number;
    try {
      const payload: unknown = JSON.parse(
        options.references.open(auth, downloadPurpose(auth, browser), ticket),
      );
      if (
        !isRecord(payload) ||
        typeof payload.expires !== "number" ||
        !Number.isSafeInteger(payload.expires)
      )
        return response(404);
      expires = payload.expires;
      target = rendererRelayDownloadTargetSchema.parse(payload.target);
    } catch {
      return response(404);
    }
    if (expires <= now()) return response(410);
    if (active >= options.capacity) {
      recordCapacity({ capacityRefusal: "download" });
      return response(503);
    }
    active++;
    let released = false;
    const delivery = options.dispatch?.delivery();
    const output = options.dispatch?.streamBuffer(auth.profileId);
    const transfer = new AbortController();
    const caller =
      options.dispatch && delivery
        ? AbortSignal.any([
            request.signal,
            options.dispatch.shutdownSignal,
            delivery.signal,
          ])
        : request.signal;
    const signal = AbortSignal.any([caller, transfer.signal]);
    const stream: {
      stopped: boolean;
      output?: ReadableStreamDefaultController<Uint8Array>;
    } = { stopped: false };
    const watch = options.dispatch?.watch(
      auth,
      signal,
      () => {
        stream.stopped = true;
        release();
        stream.output?.error(new Error("Renderer download stopped"));
      },
      output,
    );
    // The Renderer holds one Source lease for all chunks of this transfer.
    const transferId =
      target.kind === "one_off_source" || target.kind === "job_archive"
        ? randomUUID()
        : undefined;
    let transferStarted = false;
    let pending: Promise<unknown> | undefined;
    const release = () => {
      if (released) return;
      released = true;
      delivery?.clear();
      output?.release();
      transfer.abort();
      watch?.close();
      if (transferStarted) void closeTransfer();
      active--;
      caller.removeEventListener("abort", release);
      clearTimeout(expiryTimer);
    };
    const expiryTimer = setTimeout(
      () => {
        delivery?.expire();
        release();
      },
      Math.max(1, expires - now()),
    ).unref();
    caller.addEventListener("abort", release, { once: true });

    async function closeTransfer() {
      try {
        // Let an aborted pull relinquish this profile's dispatch slot first.
        await pending?.catch(() => {});
        await requestChunk(0, 0, new AbortController().signal, true);
      } catch {
        // The Renderer ends an idle transfer by itself.
      }
    }

    async function requestChunk(
      offset: number,
      limit: number,
      signal: AbortSignal,
      close = false,
    ) {
      if (!auth) throw new DispatchFailure("connection_revoked");
      if (options.dispatch)
        return options.dispatch.download(auth, signal, send, close);
      const current = options.store.authorization(auth.id),
        transport = current && options.store.transport(current.transportId);
      if (
        !current ||
        !transport ||
        !isActiveAuthorization(current, now()) ||
        transport.disabledAt !== null ||
        transport.instanceId !== current.instanceId ||
        !current.scopes.includes("mcp:read") ||
        current.instanceId !== auth.instanceId ||
        current.profileId !== auth.profileId
      )
        throw new DispatchFailure("connection_revoked");
      return send(current, transport, signal);

      async function send(
        current: ConnectionAuthorization,
        transport: ConnectionTransport,
        signal: AbortSignal,
        account?: ReplyAccount,
      ) {
        signal.throwIfAborted();
        if (!close && expires <= now())
          throw new DispatchFailure("connection_revoked");
        if (!close) transferStarted = transferId !== undefined;
        const result = await options.pull(
          current,
          transport,
          {
            version: rendererRelayVersion,
            instanceId: current.instanceId,
            grant: current.localGrantId,
            target,
            offset,
            limit,
            ...(transferId === undefined
              ? {}
              : { transfer: { id: transferId, ...(close ? { close } : {}) } }),
          },
          signal,
          account,
        );
        if (
          isRecord(result) &&
          result.relayStatus === 503 &&
          result.relayCode === "LOCKDOWN"
        )
          throw new DispatchFailure("LOCKDOWN");
        if (isRecord(result) && typeof result.relayStatus === "number")
          throw new HttpsResponseError(result.relayStatus);
        const chunk = rendererRelayDownloadChunkSchema.parse(result);
        if (
          chunk.sha256 !== target.sha256 ||
          chunk.offset !== offset ||
          chunk.mimeType !== downloadMimeType(target) ||
          chunk.size > options.maxBytes
        )
          throw new Error("Renderer download did not match its reference");
        return chunk;
      }
    }

    async function pull(offset: number, limit: number) {
      if (watch?.pending) await watch.pending;
      if (released || expires <= now())
        throw new DispatchFailure("connection_revoked");
      const reading = requestChunk(offset, limit, signal);
      pending = reading;
      try {
        return await reading;
      } finally {
        pending = undefined;
      }
    }

    try {
      await watch?.check();
      const information = options.dispatch
        ? await options.dispatch.whenAvailable(signal, () => pull(0, 0))
        : await pull(0, 0);
      signal.throwIfAborted();
      const etag = `"sha256-${target.sha256}"`;
      const range = request.headers.get("Range"),
        ifRange = request.headers.get("If-Range");
      const useRange = range !== null && (ifRange === null || ifRange === etag);
      const span = useRange
        ? parseRange(range, information.size)
        : { from: 0, to: information.size - 1 };
      if (!span) {
        release();
        return response(416, {
          "Content-Range": `bytes */${information.size}`,
        });
      }
      const suffix =
        information.mimeType === "application/zip"
          ? "zip"
          : information.mimeType === "application/pdf"
            ? "pdf"
            : "png";
      const filename =
        target.kind === "production"
          ? target.filename
          : `latex-renderer.${suffix}`;
      const sourceFile =
        target.kind === "one_off_source"
          ? target.path?.split("/").at(-1)
          : undefined;
      const headers = {
        ...protectedHeaders,
        "Content-Type": information.mimeType,
        "Content-Disposition": sourceFile
          ? attachmentDisposition(sourceFile)
          : `attachment; filename="${filename}"`,
        "Content-Length": String(span.to - span.from + 1),
        "Accept-Ranges": "bytes",
        ETag: etag,
        ...(useRange
          ? {
              "Content-Range": `bytes ${span.from}-${span.to}/${information.size}`,
            }
          : {}),
      };
      const status = useRange ? 206 : 200;
      if (request.method === "HEAD" || information.size === 0) {
        release();
        return new Response(null, { status, headers });
      }
      let offset = span.from;
      return handoff(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream.output = controller;
            },
            async pull(controller) {
              try {
                delivery?.clear();
                output?.resize(0);
                const length = Math.min(chunkBytes, span.to - offset + 1);
                // A started download waits until its link expires.
                const chunk = options.dispatch
                  ? await options.dispatch.whenAvailable(
                      signal,
                      () => pull(offset, length),
                      Infinity,
                    )
                  : await pull(offset, length);
                const bytes = Buffer.from(chunk.data, "base64");
                if (
                  chunk.size !== information.size ||
                  bytes.length !== length ||
                  bytes.toString("base64") !== chunk.data
                )
                  throw new Error("Incomplete renderer download");
                output?.resize(bytes.length + chunk.data.length);
                if (offset + length > span.to) await watch?.check();
                output?.resize(bytes.length);
                signal.throwIfAborted();
                delivery?.ready();
                controller.enqueue(bytes);
                offset += bytes.length;
                if (offset > span.to) {
                  // The Renderer ends a transfer that reached the last byte.
                  if (offset === information.size) transferStarted = false;
                  watch?.close();
                  controller.close();
                }
              } catch {
                release();
                // The HTTP adapter logs stream errors. Upstream details can contain payloads.
                controller.error(new Error("Renderer download failed"));
              }
            },
            cancel() {
              release();
            },
          }),
          { status, headers },
        ),
        caller,
        release,
        delivery,
      );
    } catch (error) {
      release();
      if (
        stream.stopped ||
        (error instanceof DispatchFailure && error.code === "LOCKDOWN")
      )
        return lockdownResponse();
      if (
        (target.kind === "one_off_source" || target.kind === "job_archive") &&
        error instanceof HttpsResponseError &&
        (error.status === 410 || error.status === 429)
      )
        return response(error.status);
      if (
        target.kind === "job_archive" &&
        error instanceof HttpsResponseError &&
        error.status === 409
      )
        return Response.json(
          { error: staleJobArchiveDescriptor },
          { status: 409, headers: protectedHeaders },
        );
      if (
        (target.kind === "production" || target.kind === "one_off_source") &&
        error instanceof HttpsResponseError &&
        error.status === 409
      )
        return Response.json(
          { error: staleExportDescriptor },
          { status: 409, headers: protectedHeaders },
        );
      if (
        error instanceof HttpsResponseError &&
        [401, 403, 404].includes(error.status)
      )
        return response(404);
      if (
        error instanceof DispatchFailure &&
        (error.code === "connection_revoked" ||
          error.code === "reauthentication_required" ||
          error.code === "insufficient_scope")
      )
        return response(404);
      return response(503);
    }
  }

  return {
    link: (
      auth: ConnectionAuthorization,
      target: RendererRelayDownloadTarget,
    ) => issue(auth, target, false)?.url,
    browserLink: (
      auth: ConnectionAuthorization,
      target: RendererRelayDownloadTarget,
    ) => (options.approveBrowser ? issue(auth, target, true) : undefined),
    handle,
  };
}

function downloadPurpose(auth: ConnectionAuthorization, browser: boolean) {
  return `${browser ? "browser-download" : "download"}:${auth.id}`;
}

export function parseRange(
  header: string,
  size: number,
): { from: number; to: number } | undefined {
  const match = /^bytes=(\d{0,16})-(\d{0,16})$/.exec(header);
  if (!match || size <= 0) return undefined;
  const [, first, last] = match;
  if (!first) {
    const suffix = Number(last);
    return Number.isSafeInteger(suffix) && suffix > 0
      ? { from: Math.max(0, size - suffix), to: size - 1 }
      : undefined;
  }
  const from = Number(first),
    to = last ? Math.min(Number(last), size - 1) : size - 1;
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && from <= to
    ? { from, to }
    : undefined;
}

const protectedHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
function response(status: number, headers?: Record<string, string>): Response {
  return new Response(null, {
    status,
    headers: { ...protectedHeaders, ...headers },
  });
}
