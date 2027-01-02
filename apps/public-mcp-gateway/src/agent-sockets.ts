import type {
  OfflineFontRoute,
  OfflineFontRevoke,
} from "./font-relay-transport.js";
import { randomBytes } from "node:crypto";
import type { Server } from "node:http";
import WebSocket, { WebSocketServer } from "ws";
import { z } from "zod";
import {
  attachmentFrameBytes,
  attachmentRelayVersion,
  isAttachmentCall,
  rendererRelayAgentPaths,
  rendererRelayScopesSchema,
  rendererRelaySocketMessage,
  rendererRelaySocketProofSchema,
  rendererRelayVersion,
  type RendererRelayDownloadRequest,
} from "@latex-renderer/contracts";
import { RelayRpc, RelayRpcError } from "@latex-renderer/shared/relay-rpc";
import { registeredClientLabel } from "./oauth-clients.js";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import { recordCapacity } from "./request-context.js";
import { AttachmentRelay } from "./attachment-relay.js";
import { ConnectedAgents } from "./agent-channels.js";
import type { ApprovedPairing, GatewayAgentPairing } from "./agent-pairing.js";
import { verifySignature } from "./agent-enrollment-proof.js";
import type { ConnectionStore } from "./connections.js";
import {
  DispatchFailure,
  type DispatchTransport,
} from "./renderer-dispatch.js";
import type { ReplyAccount, ResponseBudget } from "./dispatch-capacity.js";

// A socket cannot skip a frame to reach another profile's reply. Stop only
// while a saturated profile still has work outstanding on this channel.
export function agentFlow(
  ws: Pick<WebSocket, "pause" | "resume" | "ping">,
  budget?: ResponseBudget,
) {
  const pending = new Set<{ reply: ReplyAccount; attachment: boolean }>();
  let paused = false;
  let alive = true;
  let closed = false;
  function refresh() {
    if (closed || !budget) return;
    // An active transfer may need another frame to release its own buffers.
    const calls = [...pending];
    const stop =
      (budget.full() ||
        calls.some(({ reply }) => budget.profileFull(reply.profile))) &&
      !calls.some(
        ({ reply, attachment }) =>
          (reply.continuation || (attachment && reply.buffering)) &&
          budget.canContinue(reply.profile),
      );
    if (paused === stop) return;
    paused = stop;
    if (paused) ws.pause();
    else {
      alive = true;
      ws.resume();
    }
  }
  const unsubscribe = budget?.subscribe(refresh);
  return {
    track(reply?: ReplyAccount, attachment = false) {
      if (!budget || !reply || closed) return;
      const call = { reply, attachment };
      pending.add(call);
      refresh();
      return () => {
        pending.delete(call);
        refresh();
      };
    },
    pong() {
      alive = true;
    },
    heartbeat() {
      if (closed || (!paused && !alive)) return false;
      alive = false;
      ws.ping();
      return true;
    },
    close() {
      closed = true;
      unsubscribe?.();
      pending.clear();
    },
  };
}

interface Channel {
  flow: ReturnType<typeof agentFlow>;
  close(): void;
  rpc: RelayRpc;
  generation: string;
  productionDownloads: boolean;
  sourceDownloads: boolean;
  jobArchives: boolean;
  attachmentRelay: boolean;
}

const pairClaim = z
  .object({
    clientLabel: z.literal(true).optional(),
    permissionChoices: z.literal(true).optional(),
    prepareFonts: z.literal(true).optional(),
    code: z.string().regex(/^\d{8}$/),
    localProfileId: z.string().max(256).min(1),
  })
  .strict();
const pairApprove = z
  .object({
    id: z.string().max(128),
    nonce: z.string().max(128),
    localProfileId: z.string().max(256).min(1),
    localGrantId: z.string().max(256).min(1),
    scopes: rendererRelayScopesSchema,
  })
  .strict();

export function createGatewayAgentSockets(options: {
  origin: string;
  store: ConnectionStore;
  pairing: GatewayAgentPairing;
  maxFrameBytes: number;
  replies?: ResponseBudget;
  maxSourceBytes?: number;
  fileOrigins?: string | undefined;
  capacity: number;
  attachmentCapacity?: number;
  attachmentTimeoutMs?: number;
  cancellations?: number;
  maxSockets: number;
  timeoutMs: number;
  heartbeatMs: number;
  offlineChannels?: ConnectedAgents<Channel, Channel>;
}) {
  const attachments = new AttachmentRelay(
    options.store,
    options.attachmentCapacity ?? options.capacity,
    options.maxSourceBytes ?? DEFAULT_RESOURCE_LIMITS.maxUploadBytes,
    options.fileOrigins,
    options.origin,
    options.attachmentTimeoutMs,
  );
  const fitsAttachment = options.maxFrameBytes >= attachmentFrameBytes;
  const agents =
    options.offlineChannels ??
    new ConnectedAgents<Channel, Channel>(options.store);
  const sockets = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: options.maxFrameBytes,
  });
  const expectedHost = new URL(options.origin).host;
  const delivering = new Set<string>();

  async function deliverRevocations(
    transportId: string,
    observe?: OfflineFontRevoke,
  ): Promise<void> {
    const channel = agents.control(transportId);
    if (!channel || delivering.has(transportId)) return;
    delivering.add(transportId);
    try {
      for (const grant of options.store.pendingAgentRevocations(
        transportId,
        Date.now(),
      )) {
        const result = await channel.rpc.call(
          "renderer.revoke",
          { grant },
          AbortSignal.timeout(options.timeoutMs),
        );
        if (
          !result ||
          typeof result !== "object" ||
          !("revoked" in result) ||
          result.revoked !== true
        )
          return;
        if (options.offlineChannels && agents.control(transportId) === channel)
          observe?.(
            {
              kind: "agent",
              control: channel,
              generation: channel.generation,
              transportId,
              grant,
            },
            result,
          );
        options.store.acknowledgeAgentRevocation(transportId, grant);
      }
    } catch {
      // The next authenticated heartbeat or reconnect resumes delivery.
    } finally {
      delivering.delete(transportId);
    }
  }

  function listen(server: Server): void {
    server.on("upgrade", (request, socket, head) => {
      const kind =
        request.url === rendererRelayAgentPaths.control
          ? "control"
          : request.url === rendererRelayAgentPaths.files
            ? "files"
            : undefined;
      if (
        !kind ||
        request.headers.host !== expectedHost ||
        sockets.clients.size >= options.maxSockets
      ) {
        socket.destroy();
        return;
      }
      sockets.handleUpgrade(request, socket, head, (ws) => accept(ws, kind));
    });
  }

  function accept(ws: WebSocket, kind: "control" | "files"): void {
    const nonce = randomBytes(32).toString("base64url");
    const deadline = setTimeout(
      () => ws.terminate(),
      options.timeoutMs,
    ).unref();
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let disconnect: (() => void) | undefined;
    let flow: ReturnType<typeof agentFlow> | undefined;
    ws.on("error", () => {
      flow?.close();
      ws.terminate();
    });
    ws.on("close", () => {
      clearTimeout(deadline);
      clearInterval(heartbeat);
      flow?.close();
      disconnect?.();
    });
    ws.once("message", (raw, binary) => {
      try {
        const wire = wireText(raw);
        if (binary || Buffer.byteLength(wire) > 1024)
          throw new Error("Invalid agent handshake");
        const proof = rendererRelaySocketProofSchema.parse(
          JSON.parse(wire) as unknown,
        );
        const transport = options.store.transport(proof.transportId);
        if (
          !transport ||
          transport.instanceId !== proof.instanceId ||
          transport.disabledAt !== null ||
          transport.endpoint.kind !== "agent" ||
          (kind === "control") !== (proof.generation === null) ||
          !verifySignature(
            transport.endpoint.publicKey,
            proof.signature,
            rendererRelaySocketMessage(options.origin, kind, nonce, proof),
          )
        ) {
          ws.close(1008, "agent authorization required");
          return;
        }
        const identity = {
          transportId: transport.id,
          instanceId: transport.instanceId,
          publicKey: transport.endpoint.publicKey,
        };
        // Socket writes complete in order. An attachment read waits for queued
        // writes before reading upstream and again before it replies.
        let drained = Promise.resolve();
        const drain = async () => {
          let last;
          do {
            last = drained;
            await last;
          } while (last !== drained);
        };
        const rpc: RelayRpc = new RelayRpc(
          (message, replyTo) => {
            if (
              ws.readyState !== WebSocket.OPEN ||
              ws.bufferedAmount + Buffer.byteLength(message) >
                options.maxFrameBytes
            ) {
              if (ws.readyState === WebSocket.OPEN)
                recordCapacity({ capacityRefusal: "transport" });
              if (channel.attachmentRelay && replyTo === "attachment.read.v1")
                ws.terminate();
              throw new Error("Relay output is full");
            }
            if (!channel.attachmentRelay) return ws.send(message);
            drained = new Promise<void>((resolve, reject) => {
              ws.send(message, (error) => {
                if (error) reject(error);
                else resolve();
              });
            }).catch(() => channel.close());
          },
          options.maxFrameBytes,
          // The control socket also carries one serial revocation loop.
          kind === "control"
            ? Math.max((options.cancellations ?? 0) + 1, options.capacity)
            : options.capacity,
          async (method, payload, signal) => {
            if (
              method === "attachment.read.v1" &&
              channel.attachmentRelay &&
              fileChannel(transport.id) === channel
            ) {
              signal.throwIfAborted();
              return attachments.read(
                transport.id,
                rpc,
                payload,
                signal,
                drain,
              );
            }
            if (kind !== "control" || agents.control(transport.id) !== channel)
              throw new Error("Agent control is unavailable");
            if (method === "pair.claim") {
              const {
                code,
                localProfileId,
                clientLabel,
                permissionChoices,
                prepareFonts,
              } = pairClaim.parse(payload);
              const claim = options.pairing.claim(
                identity,
                localProfileId,
                code,
                permissionChoices,
                prepareFonts,
              );
              // Older Renderers expect the original strict response shape.
              if (!claim) return Promise.resolve(undefined);
              const { callbackHost, ...original } = claim;
              if (!clientLabel) return Promise.resolve(original);
              const files = fileChannel(transport.id);
              return Promise.resolve({
                ...original,
                ...(callbackHost
                  ? { clientLabel: registeredClientLabel(callbackHost) }
                  : {}),
                ...(files && !files.productionDownloads
                  ? { updateRequired: true }
                  : {}),
              });
            }
            if (method === "pair.approve")
              return Promise.resolve(
                options.pairing.approve(identity, pairApprove.parse(payload)),
              );
            if (method === "pair.revoke") {
              const { grant } = z
                .object({
                  grant: z.string().regex(/^relay_grant_[a-f0-9]{32}$/),
                })
                .strict()
                .parse(payload);
              return Promise.resolve(
                options.store.revokeAgentGrant(transport.id, grant, Date.now()),
              );
            }
            if (method === "agent.retire") {
              return Promise.resolve({
                retired: options.store.disableTransport(
                  transport.id,
                  Date.now(),
                ),
              });
            }
            throw new Error("Unsupported agent request");
          },
        );
        flow = agentFlow(ws, kind === "files" ? options.replies : undefined);
        const channel: Channel = {
          flow,
          rpc,
          generation: proof.generation ?? "",
          attachmentRelay:
            kind === "files" &&
            fitsAttachment &&
            proof.attachmentRelay === attachmentRelayVersion,
          productionDownloads:
            kind === "files" && proof.productionDownloads === true,
          jobArchives: kind === "files" && proof.jobArchives === true,
          sourceDownloads: kind === "files" && proof.sourceDownloads === true,
          close: () => {
            channel.flow.close();
            rpc.close();
            ws.terminate();
          },
        };
        if (kind === "control") {
          const generation = agents.attachControl(identity, channel);
          if (!generation) {
            channel.close();
            return;
          }
          channel.generation = generation;
          disconnect = () => {
            rpc.close();
            agents.detachControl(transport.id, generation);
          };
        } else {
          if (!agents.attachFiles(identity, channel.generation, channel)) {
            flow.close();
            ws.close(1008, "agent generation required");
            return;
          }
          disconnect = () => {
            rpc.close();
            agents.detachFiles(transport.id, channel.generation, channel);
          };
        }
        clearTimeout(deadline);
        ws.on("pong", () => {
          channel.flow.pong();
          if (kind === "control") void deliverRevocations(transport.id);
        });
        heartbeat = setInterval(() => {
          if (
            !agents.control(transport.id) ||
            ws.readyState !== WebSocket.OPEN ||
            !channel.flow.heartbeat()
          ) {
            channel.close();
          }
        }, options.heartbeatMs).unref();
        ws.on("message", (message, isBinary) => {
          if (isBinary) {
            channel.close();
            return;
          }
          void rpc.receive(wireText(message)).catch(() => channel.close());
        });
        ws.send(
          JSON.stringify({
            generation: channel.generation,
            ...(kind === "control"
              ? {
                  clientLabel: true,
                  permissionChoices: true,
                  prepareFonts: true,
                }
              : {}),
            version: rendererRelayVersion,
          }),
        );
        if (kind === "control") void deliverRevocations(transport.id);
      } catch {
        flow?.close();
        ws.close(1008, "agent handshake rejected");
      }
    });
    ws.send(
      JSON.stringify({
        nonce,
        version: rendererRelayVersion,
        ...(kind === "files"
          ? {
              productionDownloads: true,
              sourceDownloads: true,
              jobArchives: true,
              ...(fitsAttachment && {
                attachmentRelay: attachmentRelayVersion,
              }),
            }
          : {}),
      }),
    );
  }

  function fileChannel(transportId: string) {
    const control = agents.control(transportId);
    return control && agents.files(transportId, control.generation);
  }

  const dispatch: DispatchTransport = async ({
    offlineFont,
    authorization,
    transport,
    operation,
    signal,
    reply,
  }) => {
    const channel =
      operation.method === "tools/call" && operation.name === "cancel_render"
        ? agents.control(transport.id)
        : fileChannel(transport.id);
    if (!channel) throw new DispatchFailure("connection_offline");
    const deadline = AbortSignal.any([
      signal,
      AbortSignal.timeout(options.timeoutMs),
    ]);
    const attachment =
      operation.method === "tools/call" && isAttachmentCall(operation);
    if (attachment && !channel.attachmentRelay)
      throw new DispatchFailure("agent_upgrade_required");
    if (attachment && !attachments.enabled)
      throw new DispatchFailure("attachment_unsupported");
    const transfer = attachment
      ? attachments.begin(
          authorization,
          channel.rpc,
          operation,
          deadline,
          reply,
        )
      : undefined;
    if (offlineFont) {
      const control = agents.control(transport.id);
      if (
        !options.offlineChannels ||
        !control ||
        control.generation !== channel.generation ||
        agents.files(transport.id, control.generation) !== channel
      )
        throw new DispatchFailure("connection_offline");
      offlineFont.check(
        {
          kind: "agent",
          control,
          generation: control.generation,
          transportId: transport.id,
          grant: authorization.localGrantId,
        },
        authorization.scopes,
        channel,
      );
    }
    const untrack = channel.flow.track(reply, Boolean(transfer));
    const result = await channel.rpc
      .call(
        transfer ? "renderer.attachment.v1" : "renderer.call",
        {
          version: rendererRelayVersion,
          instanceId: authorization.instanceId,
          grant: authorization.localGrantId,
          scopes: authorization.scopes,
          operation: transfer?.operation ?? operation,
          ...(offlineFont?.fontRpcId && { fontRpcId: offlineFont.fontRpcId }),
        },
        deadline,
        Boolean(transfer),
        reply?.complete,
      )
      .finally(() => {
        untrack?.();
        transfer?.close();
      })
      .catch((error: unknown) => {
        if (error instanceof RelayRpcError && error.code === "busy")
          throw new DispatchFailure("gateway_busy");
        if (
          transfer &&
          !transfer.delivered() &&
          error instanceof RelayRpcError
        ) {
          if (error.code === "disconnected")
            throw new DispatchFailure("connection_offline");
          if (error.code === "request_ended")
            throw new DispatchFailure("operation_expired");
        }
        if (error instanceof RelayRpcError && error.code === "send_failed")
          throw new DispatchFailure("connection_offline");
        if (error instanceof Error) throw error;
        throw new Error("Agent request failed");
      });
    if (
      typeof result === "object" &&
      result !== null &&
      "relayStatus" in result
    ) {
      if (
        result.relayStatus === 503 &&
        "relayCode" in result &&
        result.relayCode === "LOCKDOWN"
      )
        throw new DispatchFailure("LOCKDOWN");
      if (result.relayStatus === 401) {
        options.store.requireAgentReauthentication(authorization);
        throw new DispatchFailure("reauthentication_required");
      }
      if (result.relayStatus === 403)
        throw new DispatchFailure("insufficient_scope");
      if (
        result.relayStatus === 404 ||
        (result.relayStatus === 400 && transfer) ||
        (result.relayStatus === 400 &&
          operation.method === "tools/call" &&
          operation.name === "get_source_attachment_status")
      )
        throw new DispatchFailure("renderer_upgrade_required");
      throw new DispatchFailure("renderer_unavailable");
    }
    return result;
  };

  return {
    listen,
    offlineFontRoute(
      transportId: string,
      grant: string,
    ): OfflineFontRoute | undefined {
      if (!options.offlineChannels) return;
      const control = agents.control(transportId);
      if (!control) return;
      const generation = control.generation;
      const files = agents.files(transportId, generation);
      if (
        !files ||
        files.generation !== generation ||
        control.rpc.closed ||
        files.rpc.closed
      )
        return;
      return {
        connectionId: generation,
        files,
        source: { kind: "agent", transportId, grant, control, generation },
        current() {
          return (
            !control.rpc.closed &&
            !files.rpc.closed &&
            agents.control(transportId) === control &&
            control.generation === generation &&
            agents.files(transportId, generation) === files &&
            files.generation === generation
          );
        },
      };
    },
    dispatch,
    async verifyGrant(approved: ApprovedPairing, signal: AbortSignal) {
      const channel = fileChannel(approved.transportId);
      if (!channel) throw new DispatchFailure("connection_offline");
      const result = await channel.rpc.call(
        "renderer.call",
        {
          version: rendererRelayVersion,
          instanceId: approved.instanceId,
          grant: approved.localGrantId,
          scopes: approved.scopes,
          operation: {
            method: "tools/call",
            name: "verify_relay_grant",
            arguments: { profile: approved.localProfileId },
          },
        },
        AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]),
      );
      if (
        typeof result === "object" &&
        result !== null &&
        "relayStatus" in result
      ) {
        if (result.relayStatus === 400)
          throw new DispatchFailure("renderer_upgrade_required");
        if (result.relayStatus === 503)
          throw new DispatchFailure("gateway_busy");
      }
      if (channel !== fileChannel(approved.transportId))
        throw new DispatchFailure("connection_offline");
      return result === true;
    },
    online(transportId: string): boolean {
      return Boolean(fileChannel(transportId));
    },
    supportsAttachments: (transportId: string) =>
      attachments.enabled && fileChannel(transportId)?.attachmentRelay === true,
    supportsProductionDownloads: (transportId: string) =>
      fileChannel(transportId)?.productionDownloads === true,
    /** Undefined while the agent is offline. */
    supportsJobArchives: (transportId: string) =>
      fileChannel(transportId)?.jobArchives,
    supportsSourceDownloads: (transportId: string) =>
      fileChannel(transportId)?.sourceDownloads,
    deliverRevocations,
    async download(
      transportId: string,
      request: RendererRelayDownloadRequest,
      signal: AbortSignal,
      reply?: ReplyAccount,
    ) {
      const files = fileChannel(transportId);
      if (!files) throw new DispatchFailure("connection_offline");
      if (
        (request.target.kind === "job_archive" && !files.jobArchives) ||
        (request.target.kind === "production" && !files.productionDownloads) ||
        (request.target.kind === "one_off_source" && !files.sourceDownloads)
      )
        throw new DispatchFailure("renderer_upgrade_required");
      const untrack = files.flow.track(reply);
      return files.rpc
        .call(
          "renderer.download",
          request,
          AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]),
          false,
          reply?.complete,
        )
        .finally(untrack)
        .catch((error: unknown) => {
          if (error instanceof RelayRpcError && error.code === "busy") {
            recordCapacity({ capacityRefusal: "transport" });
            throw new DispatchFailure("gateway_busy");
          }
          throw error;
        });
    },
    close() {
      for (const client of sockets.clients) client.terminate();
      sockets.close();
    },
  };
}

function wireText(data: WebSocket.RawData): string {
  return (
    Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.isBuffer(data)
        ? data
        : Buffer.from(data)
  ).toString("utf8");
}
