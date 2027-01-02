import { readFontRelayRequest } from "@latex-renderer/contracts/font-preparation";
import { sign, type KeyObject } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import {
  attachmentFrameBytes,
  attachmentRelayVersion,
  isAttachmentCall,
  rendererRelayRequestSchema,
  rendererRelayAgentPaths,
  rendererRelaySocketMessage,
  rendererRelayVersion,
} from "@latex-renderer/contracts";
import { RelayRpc } from "@latex-renderer/shared/relay-rpc";

interface LiveChannel {
  clientLabel: boolean;
  permissionChoices: boolean;
  prepareFonts: boolean;
  generation: string;
  attachmentRelay: boolean;
  rpc: RelayRpc;
  closed: Promise<number>;
  close(): void;
}

function hideAttachmentTools(reply: unknown) {
  const record = (value: unknown) =>
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : undefined;
  const result = record(record(reply)?.result);
  const body = record(record(result?.structuredContent)?.result);
  const capabilities = record(body?.capabilities);
  if (!capabilities) return;
  capabilities.attachmentImport = false;
  const connection = record(capabilities.connection);
  if (Array.isArray(connection?.operations))
    connection.operations = connection.operations.filter(
      (name) =>
        name !== "import_source_attachment" &&
        name !== "request_attached_pdf_inspection",
    );
}

export class AgentGatewayConnection {
  #control: LiveChannel | undefined;
  #files: LiveChannel | undefined;

  constructor(
    private readonly options: {
      origin: string;
      instanceId: string;
      transportId: string;
      key: KeyObject;
      maximumBytes: number;
      capacity: number;
      timeoutMs: number;
      legacyFontRelay?: boolean;
      execute: (
        method: string,
        payload: unknown,
        signal: AbortSignal,
        availabilityGeneration?: string,
      ) => Promise<unknown>;
    },
  ) {
    const origin = URL.parse(options.origin);
    if (
      !origin ||
      origin.origin !== options.origin ||
      origin.protocol !== "https:" ||
      options.key.asymmetricKeyType !== "ed25519"
    )
      throw new Error("Invalid outbound agent connection configuration");
  }

  get supportsPermissionChoices(): boolean {
    return this.#control?.permissionChoices === true;
  }

  get supportsPrepareFonts(): boolean {
    return this.#control?.prepareFonts === true;
  }

  get supportsClientLabel(): boolean {
    return this.#control?.clientLabel === true;
  }

  get online(): boolean {
    return this.#control !== undefined && !this.#control.rpc.closed;
  }

  call(
    method: string,
    payload: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    if (!this.#control)
      return Promise.reject(new Error("AI connections gateway is offline"));
    return this.#control.rpc.call(
      method,
      payload,
      AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs)]),
    );
  }

  async readAttachment(
    payload: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    if (!this.#files?.attachmentRelay)
      throw new Error("Attachment channel unavailable");
    return this.#files.rpc.call(
      "attachment.read.v1",
      payload,
      AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs)]),
      true,
    );
  }

  async run(signal: AbortSignal): Promise<void> {
    let backoff = 1_000;
    while (!signal.aborted) {
      try {
        const control = await this.#connect("control", null, signal);
        this.#control = control;
        backoff = 1_000;
        const fileSession = new AbortController();
        const files = this.#runFiles(
          control.generation,
          AbortSignal.any([signal, fileSession.signal]),
        );
        const code = await control.closed;
        fileSession.abort();
        await files;
        if (code === 1008) throw new RejectedAgent();
      } catch (error) {
        if (error instanceof RejectedAgent) throw error;
      } finally {
        this.#control?.close();
        this.#control = undefined;
      }
      await delay(
        backoff + Math.floor((Math.random() * backoff) / 2),
        undefined,
        { signal },
      ).catch(() => undefined);
      backoff = Math.min(backoff * 2, 30_000);
    }
  }

  async receive(
    method: string,
    payload: unknown,
    signal: AbortSignal,
    generation: string | null,
    attachmentRelay: boolean,
  ) {
    const { execute } = this.options;

    if (method === "renderer.call" || method === "renderer.attachment.v1") {
      const files =
        !this.options.legacyFontRelay &&
        method === "renderer.call" &&
        generation;
      const parsed = files ? readFontRelayRequest(payload) : undefined;
      const input =
        parsed?.request ?? rendererRelayRequestSchema.parse(payload);
      if (files && input.instanceId !== this.options.instanceId)
        throw new Error("Invalid relay instance");
      if (parsed?.fontDeadline !== undefined) {
        const remaining = parsed.fontDeadline - Date.now();
        if (remaining <= 0) throw new Error("Expired font request");
        signal = AbortSignal.any([
          signal,
          AbortSignal.timeout(Math.min(remaining, this.options.timeoutMs)),
        ]);
      }
      const { operation } = input;
      if (
        files &&
        operation.method === "tools/call" &&
        operation.name === "check_renderer_availability"
      )
        return execute(method, payload, signal, files);
      if (
        isAttachmentCall(operation) &&
        (!attachmentRelay || method !== "renderer.attachment.v1")
      )
        return {
          result: {
            isError: true,
            structuredContent: {
              success: false,
              error: { code: "GATEWAY_UPDATE_REQUIRED" },
            },
          },
        };
      if (
        !attachmentRelay &&
        operation.method === "tools/call" &&
        operation.name === "get_renderer_capabilities"
      ) {
        const reply = await execute(method, payload, signal);
        hideAttachmentTools(reply);
        return reply;
      }
    }
    return execute(method, payload, signal);
  }
  async #runFiles(generation: string, signal: AbortSignal): Promise<void> {
    let backoff = 1_000;
    while (!signal.aborted) {
      try {
        const files = await this.#connect("files", generation, signal);
        backoff = 1_000;
        this.#files = files;
        await files.closed;
        this.#files = undefined;
      } catch {
        // The control connection can still accept cancellations while the file channel reconnects.
      }
      await delay(
        backoff + Math.floor((Math.random() * backoff) / 2),
        undefined,
        { signal },
      ).catch(() => undefined);
      backoff = Math.min(backoff * 2, 30_000);
    }
  }

  #connect(
    kind: "control" | "files",
    generation: string | null,
    signal: AbortSignal,
  ): Promise<LiveChannel> {
    const {
      origin,
      instanceId,
      transportId,
      key,
      timeoutMs,
      maximumBytes,
      capacity,
    } = this.options;
    const url = new URL(rendererRelayAgentPaths[kind], origin);
    url.protocol = "wss:";
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const ws = new WebSocket(url, {
        handshakeTimeout: timeoutMs,
        maxPayload: maximumBytes,
        perMessageDeflate: false,
        followRedirects: false,
      });
      const timer = setTimeout(() => ws.terminate(), timeoutMs).unref();
      let lastHeartbeat = Date.now();
      const heartbeat = setInterval(() => {
        if (Date.now() - lastHeartbeat > 90_000) ws.terminate();
      }, 30_000).unref();
      ws.on("ping", () => {
        lastHeartbeat = Date.now();
      });
      const stop = () => ws.terminate();
      signal.addEventListener("abort", stop, { once: true });
      let notifyClosed: (code: number) => void = () => undefined;
      const closed = new Promise<number>((done) => {
        notifyClosed = done;
      });
      let attachmentRelay = false;
      const rpc = new RelayRpc(
        (wire) => {
          if (
            ws.readyState !== WebSocket.OPEN ||
            ws.bufferedAmount + Buffer.byteLength(wire) > maximumBytes
          )
            throw new Error("Agent output is full");
          ws.send(wire);
        },
        maximumBytes,
        capacity,
        (method, payload, signal) =>
          this.receive(method, payload, signal, generation, attachmentRelay),
      );
      let challengeSent = false,
        authenticated = false;
      ws.on("error", () => ws.terminate());
      ws.on("close", (code) => {
        clearTimeout(timer);
        clearInterval(heartbeat);
        signal.removeEventListener("abort", stop);
        rpc.close();
        notifyClosed(code);
        if (!authenticated)
          reject(
            code === 1008
              ? new RejectedAgent()
              : new Error("Gateway handshake failed"),
          );
      });
      ws.on("message", (raw, binary) => {
        const wire = (
          Array.isArray(raw)
            ? Buffer.concat(raw)
            : Buffer.from(raw as Uint8Array)
        ).toString("utf8");
        if (binary) {
          ws.terminate();
          return;
        }
        if (authenticated) {
          void rpc.receive(wire).catch(() => ws.terminate());
          return;
        }
        try {
          if (Buffer.byteLength(wire) > 1024)
            throw new Error("Invalid gateway handshake");
          const frame: unknown = JSON.parse(wire);
          if (
            typeof frame !== "object" ||
            frame === null ||
            !("version" in frame) ||
            frame.version !== rendererRelayVersion
          )
            throw new Error("Unsupported gateway relay protocol");
          if (
            !challengeSent &&
            "nonce" in frame &&
            typeof frame.nonce === "string" &&
            /^[A-Za-z0-9_-]{43}$/.test(frame.nonce)
          ) {
            attachmentRelay =
              kind === "files" &&
              maximumBytes >= attachmentFrameBytes &&
              "attachmentRelay" in frame &&
              frame.attachmentRelay === attachmentRelayVersion;
            const proof = {
              ...(attachmentRelay
                ? ({ attachmentRelay: attachmentRelayVersion } as const)
                : {}),
              version: rendererRelayVersion,
              instanceId,
              transportId,
              generation,
              ...(kind === "files" &&
              "productionDownloads" in frame &&
              frame.productionDownloads === true
                ? { productionDownloads: true as const }
                : {}),
              ...(kind === "files" &&
              "jobArchives" in frame &&
              frame.jobArchives === true
                ? { jobArchives: true as const }
                : {}),
              ...(kind === "files" &&
              "sourceDownloads" in frame &&
              frame.sourceDownloads === true
                ? { sourceDownloads: true as const }
                : {}),
            } as const;
            const signature = sign(
              null,
              Buffer.from(
                rendererRelaySocketMessage(origin, kind, frame.nonce, proof),
              ),
              key,
            ).toString("base64url");
            ws.send(JSON.stringify({ ...proof, signature }));
            challengeSent = true;
            return;
          }
          if (
            !challengeSent ||
            !("generation" in frame) ||
            typeof frame.generation !== "string" ||
            !/^[A-Za-z0-9_-]{32}$/.test(frame.generation) ||
            (generation !== null && generation !== frame.generation)
          )
            throw new Error("Unsupported gateway connection generation");
          authenticated = true;
          clearTimeout(timer);
          resolve({
            generation: frame.generation,
            prepareFonts:
              "prepareFonts" in frame && frame.prepareFonts === true,
            permissionChoices:
              "permissionChoices" in frame && frame.permissionChoices === true,
            clientLabel: "clientLabel" in frame && frame.clientLabel === true,
            attachmentRelay,
            rpc,
            closed,
            close: stop,
          });
        } catch {
          ws.close(1008, "invalid gateway handshake");
        }
      });
    });
  }
}

class RejectedAgent extends Error {
  constructor() {
    super(
      "The gateway rejected the agent. Review its registration before restarting.",
    );
  }
}
