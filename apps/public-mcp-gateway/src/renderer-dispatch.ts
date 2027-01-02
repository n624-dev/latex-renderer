import { personalPreparation } from "@latex-renderer/contracts/font-preparation";
import type { OfflineFontSend } from "./font-relay-transport.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import {
  abortable,
  terminalJobStatuses,
  lockdownResponse,
  sleep,
  waitForJobStatus,
} from "@latex-renderer/shared";
import {
  JobStatusSchema,
  isAttachmentCall,
  rendererMcpToolPolicies,
  prepareFontsScope,
  type RendererMcpScope,
  type RendererMcpTool,
  type RendererRelayOperation,
} from "@latex-renderer/contracts";
import {
  isActiveAuthorization,
  type ConnectionAuthorization,
  type ConnectionStore,
  type ConnectionTransport,
} from "./connections.js";
import {
  busy,
  DispatchCapacity,
  DispatchFailure,
  dispatchLimits,
  type ReplyAccount,
  type DispatchMode,
  type TransferBuffer,
  type DispatchLimits,
} from "./dispatch-capacity.js";
import { handoff, recordCapacity, replyDelivery } from "./request-context.js";

export function invalidOperation(message: string) {
  return {
    isError: true,
    structuredContent: {
      success: false,
      error: { code: "invalid_operation", message },
    },
    content: [{ type: "text" as const, text: message }],
  };
}

export { DispatchFailure } from "./dispatch-capacity.js";

interface DestinationRequest {
  offlineFont?: OfflineFontSend;
  authorization: ConnectionAuthorization;
  transport: ConnectionTransport;
  operation: RendererRelayOperation;
  signal: AbortSignal;
  remainingMs?: number;
  reply?: ReplyAccount;
}

type CapabilityProbe = { capabilitiesReply: object };

export type DispatchTransport = (
  request: DestinationRequest,
) => Promise<unknown>;

export function asRendererTool(name: string): RendererMcpTool | undefined {
  if (name === "verify_attachment_delivery_origin") return undefined;
  return Object.hasOwn(rendererMcpToolPolicies, name)
    ? (name as RendererMcpTool)
    : undefined;
}

function requiresLiveGrant(scope: RendererMcpScope | null): boolean {
  return scope === prepareFontsScope;
}

const failedTool = z.object({ result: z.object({ isError: z.literal(true) }) });
const statusReply = z.object({
  result: z.object({
    structuredContent: z.object({
      success: z.literal(true),
      result: z.object({ job: z.object({ status: JobStatusSchema }) }),
    }),
  }),
});

export class RendererDispatch {
  readonly #shutdown = new AbortController();

  get shutdownSignal() {
    return this.#shutdown.signal;
  }

  close() {
    this.#shutdown.abort();
  }

  // MCP converts handler errors into successful HTTP responses. Preserve
  // the transport refusal, including for resources and native attachments.
  readonly #request = new AsyncLocalStorage<{
    deadline: number;
    releases: Set<() => void>;
    capabilityReplies?: WeakMap<object, ConnectionAuthorization>;
    delivery: ReturnType<typeof replyDelivery>;
    end: AbortController;
    authenticate: (() => ConnectionAuthorization | undefined) | undefined;
    dispatched: boolean;
    stopped: boolean;
  }>();
  readonly #slots: DispatchCapacity;
  readonly #statusWaits = new Map<string, number>();
  #activeStatusWaits = 0;
  readonly #statusBudgetFullAt = new Map<string, number>();

  // A profile can burst five follow-ups and regain one every three seconds.
  // Store only when the bucket will be full again, across all authorizations.
  #takeStatusFollowUp(profileId: string) {
    const now = this.clock();
    const refillMs = 3000;
    const maxProfiles = 4096;
    const fullAt = Math.max(
      now,
      this.#statusBudgetFullAt.get(profileId) ?? now,
    );
    if (fullAt + refillMs > now + 5 * refillMs) return false;
    // Never evict a live budget to admit a new profile.
    if (
      !this.#statusBudgetFullAt.has(profileId) &&
      this.#statusBudgetFullAt.size >= maxProfiles
    ) {
      for (const [id, time] of this.#statusBudgetFullAt)
        if (time <= now) this.#statusBudgetFullAt.delete(id);
      if (this.#statusBudgetFullAt.size >= maxProfiles) return false;
    }
    this.#statusBudgetFullAt.set(profileId, fullAt + refillMs);
    return true;
  }

  constructor(
    private readonly store: Pick<
      ConnectionStore,
      "authorization" | "transport"
    >,
    private readonly transports: {
      https: DispatchTransport;
      agent: DispatchTransport;
    },
    capacity: number | DispatchLimits | DispatchCapacity,
    private readonly clock = Date.now,
  ) {
    this.#slots =
      capacity instanceof DispatchCapacity
        ? capacity
        : new DispatchCapacity(
            typeof capacity === "number"
              ? dispatchLimits({ GATEWAY_MAX_OPERATIONS: String(capacity) })
              : capacity,
          );
  }

  get responseBytes() {
    return this.#slots.replies.used;
  }

  streamBuffer(profile: string) {
    return this.#slots.replies.stream(profile);
  }

  delivery() {
    return replyDelivery(this.#slots.limits.deliveryMs);
  }

  async serve(
    token: ConnectionAuthorization,
    signal: AbortSignal,
    action: (hold: (release: () => void) => void) => Promise<Response>,
    authenticate?: () => ConnectionAuthorization | undefined,
  ): Promise<Response> {
    const delivery = this.delivery();
    signal = AbortSignal.any([signal, this.shutdownSignal, delivery.signal]);
    signal.throwIfAborted();
    const releases = new Set<() => void>();
    const state = {
      delivery,
      authenticate,
      deadline: performance.now() + this.#slots.limits.timeoutMs,
      dispatched: false,
      stopped: false,
      releases,
      end: new AbortController(),
    };
    const release = () => {
      delivery.clear();
      state.end.abort();
      for (const done of releases) done();
      releases.clear();
    };
    const hold = (done: () => void) => {
      if (state.end.signal.aborted) done();
      else releases.add(done);
    };
    signal.addEventListener("abort", release, { once: true });
    try {
      // Legacy SSE can return headers before the tool has even been admitted.
      const response = await abortable(delivery.signal, async () => {
        const result = await this.#request.run(state, action, hold);
        if (delivery.signal.aborted) void result.body?.cancel().catch(() => {});
        return result;
      });
      // Discovery, profile and cached replies can be answered entirely here.
      if (!state.dispatched && response.ok)
        state.stopped =
          (await this.#request.run(state, () =>
            this.availability(token, signal),
          )) === "stopped";
      if (!state.stopped) {
        // A local reply can retain just the request body. SSE headers may
        // precede dispatch, so wait for the final event in that case.
        const streaming = response.headers
          .get("content-type")
          ?.startsWith("text/event-stream");
        if (releases.size && !streaming) delivery.ready();
        return handoff(
          response,
          signal,
          release,
          delivery,
          streaming && releases.size > 0,
        );
      }
      void response.body?.cancel().catch(() => {});
      release();
      return lockdownResponse();
    } catch (error) {
      release();
      throw error;
    } finally {
      signal.removeEventListener("abort", release);
    }
  }

  async toolScopes(
    token: ConnectionAuthorization,
    signal: AbortSignal,
    capabilitiesReply?: object,
  ) {
    const probe = await this.availability(
      token,
      signal,
      capabilitiesReply && { capabilitiesReply },
    );
    // Only pre-existing permissions may fall back to the stored approval
    // when a peer cannot report its current grant.
    const current = this.store.authorization(token.id);
    if (
      !current ||
      !isActiveAuthorization(current, this.clock()) ||
      current.instanceId !== token.instanceId ||
      current.profileId !== token.profileId ||
      probe === "stopped"
    )
      return [];
    return token.scopes.filter(
      (scope) =>
        current.scopes.includes(scope) &&
        (requiresLiveGrant(scope)
          ? current.transportId === token.transportId &&
            current.localGrantId === token.localGrantId &&
            probe?.scopes?.includes(scope)
          : !probe?.scopes || probe.scopes.includes(scope)),
    );
  }

  // An absent report is inconclusive. The Renderer also checks the grant
  // and current account again when it receives the operation.
  private async availability(
    token: ConnectionAuthorization,
    signal: AbortSignal,
    mode?: TransferBuffer | CapabilityProbe,
  ) {
    try {
      const result = await this.call(
        token,
        {
          method: "tools/call",
          name: "check_renderer_availability",
          arguments: {},
        },
        signal,
        mode,
      );
      if (
        result &&
        typeof result === "object" &&
        "available" in result &&
        result.available === true
      ) {
        const generation =
          "generation" in result ? result.generation : undefined;
        const reported = "scopes" in result ? result.scopes : undefined;
        return {
          scopes:
            reported === undefined
              ? undefined
              : token.scopes.filter(
                  (scope) =>
                    Array.isArray(reported) && reported.includes(scope),
                ),
          generation: typeof generation === "string" ? generation : undefined,
        };
      }
    } catch (error) {
      if (
        error instanceof DispatchFailure &&
        [
          "insufficient_scope",
          "connection_revoked",
          "reauthentication_required",
        ].includes(error.code)
      )
        return { scopes: [] as RendererMcpScope[], generation: undefined };
      if (error instanceof DispatchFailure && error.code === "LOCKDOWN")
        return "stopped" as const;
    }
    return undefined;
  }

  // A slow peer can leave a stream open without asking for another chunk.
  watch(
    token: ConnectionAuthorization,
    signal: AbortSignal,
    stop: () => void,
    transfer?: TransferBuffer,
  ) {
    let generation: string | undefined;
    let pending: Promise<void> | undefined;
    let closed = false;
    const poll = async () => {
      const result = await this.availability(token, signal, transfer);
      if (closed || signal.aborted || !result) return;
      if (result === "stopped") return stop();
      generation ??= result.generation;
      if (result.generation !== undefined && result.generation !== generation)
        stop();
    };
    const check = async () => {
      // A poll already in flight may predate the last chunk.
      if (pending) await pending;
      if (closed || signal.aborted) return;
      pending = poll().finally(() => {
        pending = undefined;
      });
      await pending;
    };
    const timer = setInterval(() => {
      if (!pending) void check();
    }, 1500).unref();
    return {
      check,
      get pending() {
        return pending;
      },
      close() {
        closed = true;
        clearInterval(timer);
      },
    };
  }

  async call(
    token: ConnectionAuthorization,
    operation: RendererRelayOperation,
    signal: AbortSignal,
    mode?: "advisory" | { charged: boolean } | TransferBuffer | CapabilityProbe,
    offlineFont?: OfflineFontSend,
  ): Promise<unknown> {
    const request = this.#request.getStore();
    if (request) request.dispatched = true;
    const deadline =
      request?.deadline ?? performance.now() + this.#slots.limits.timeoutMs;
    signal = AbortSignal.any([
      signal,
      request?.end.signal ?? this.shutdownSignal,
    ]);
    // Waiting inside a relay call would occupy both dispatch and agent capacity.
    // Reauthorize each short read, releasing both slots before sleeping.
    if (
      operation.method === "tools/call" &&
      operation.name === "get_render_status"
    ) {
      const { waitSeconds, ...args } = operation.arguments;
      if (typeof waitSeconds === "number") {
        // Only the wait reservation spans the sleeps between reads.
        const waiting = waitSeconds > 0;
        const { total, perProfile } = this.#slots.limits;
        const count = this.#statusWaits.get(token.profileId) ?? 0;
        if (waiting) {
          if (
            (total && this.#activeStatusWaits >= total) ||
            (perProfile && count >= perProfile)
          )
            throw busy("status");
          this.#activeStatusWaits++;
          this.#statusWaits.set(token.profileId, count + 1);
        }
        try {
          const poll = { charged: false };
          let delayMs = waitSeconds === 1 ? 500 : 1000;
          return await waitForJobStatus(
            (readSignal) =>
              this.call(
                token,
                { ...operation, arguments: args },
                readSignal,
                waiting ? poll : undefined,
              ),
            (reply) => (poll.charged ? undefined : this.#pollStatus(reply)),
            waitSeconds,
            AbortSignal.any([
              signal,
              AbortSignal.timeout(
                Math.max(0, Math.ceil(deadline - performance.now())),
              ),
            ]),
            async (waitSignal) => {
              await sleep(delayMs, waitSignal);
              delayMs *= 2;
              return this.#takeStatusFollowUp(token.profileId);
            },
          );
        } finally {
          if (waiting) {
            const release = () => {
              this.#activeStatusWaits--;
              const left = (this.#statusWaits.get(token.profileId) ?? 1) - 1;
              if (left) this.#statusWaits.set(token.profileId, left);
              else this.#statusWaits.delete(token.profileId);
            };
            if (request && !signal.aborted) {
              // A wait can return its last running observation without a lease.
              request.releases.add(release);
              request.delivery.ready();
            } else release();
          }
        }
      }
    }
    const tool =
      operation.method === "tools/call"
        ? asRendererTool(operation.name)
        : undefined;
    const scope = tool ? rendererMcpToolPolicies[tool].scope : "mcp:read";
    // Cached tool calls can bypass discovery. Recheck the live permission
    // before reading the authorization used to dispatch the operation.
    if (
      scope &&
      requiresLiveGrant(scope) &&
      (!token.scopes.includes(scope) ||
        !(await this.toolScopes(token, signal)).includes(scope))
    )
      throw new DispatchFailure("insufficient_scope");
    const probe =
      operation.method === "tools/call" &&
      operation.name === "check_renderer_availability";
    const preparation =
      offlineFont?.fontRpcId && personalPreparation({ operation });
    if (
      offlineFont &&
      !preparation &&
      (!probe || offlineFont.fontRpcId !== undefined)
    )
      throw new DispatchFailure("invalid_operation");
    if (
      !preparation &&
      !probe &&
      operation.method === "tools/call" &&
      (!tool || tool === "get_profile")
    )
      throw new DispatchFailure("invalid_operation");
    const optional = probe || mode === "advisory";
    // The original transport has finished, but delivery still owns its slot.
    // Only this reply's scope check can use it, once, in the same request.
    const retained = request?.capabilityReplies;
    const continuation =
      probe &&
      retained &&
      typeof mode === "object" &&
      "capabilitiesReply" in mode &&
      retained.get(mode.capabilitiesReply) === token &&
      retained.delete(mode.capabilitiesReply);
    const type =
      tool === "cancel_render"
        ? "cancel"
        : typeof mode === "object" && "buffered" in mode
          ? mode
          : "work";

    return this.#run(
      token,
      probe ? null : scope,
      type,
      signal,
      deadline,
      continuation ? "capabilityProbe" : optional,
      async ({ authorization, transport }, signal, remainingMs, reply) => {
        try {
          if (
            preparation &&
            (!authorization.scopes.includes(prepareFontsScope) ||
              !authorization.scopes.includes("mcp:render"))
          )
            throw new DispatchFailure("insufficient_scope");
          const send = () =>
            this.transports[transport.endpoint.kind]({
              ...(offlineFont && { offlineFont }),
              authorization,
              transport,
              operation,
              signal,
              remainingMs,
              reply,
            });
          // The attachment relay knows whether the final digest was sent.
          // Let it distinguish an interrupted intake from an uncertain write.
          if (
            transport.endpoint.kind === "agent" &&
            isAttachmentCall(operation)
          )
            return await send();
          const result = await abortable(signal, send);
          if (typeof mode === "object" && "charged" in mode)
            mode.charged = reply.charged;
          return result;
        } catch (error) {
          if (error instanceof DispatchFailure) {
            if (request && error.code === "LOCKDOWN") request.stopped = true;
            if (!optional && error.code === "gateway_busy")
              recordCapacity({ capacityRefusal: "transport" });
            throw error;
          }
          // Only transport failures can leave a forwarded write uncertain.
          const retry = tool ? rendererMcpToolPolicies[tool].replay : "read";
          throw new DispatchFailure(
            !preparation && retry === "read"
              ? "renderer_unavailable"
              : "outcome_unknown",
          );
        }
      },
      (reply, charged) => {
        if (optional || !request) return false;
        // Tool failures are reduced to fixed public recovery fields. An
        // expired attachment can then probe peer support without nesting.
        if (tool && failedTool.safeParse(reply).success) return charged;
        if (
          tool === "get_renderer_capabilities" &&
          reply &&
          typeof reply === "object"
        ) {
          request.capabilityReplies ??= new WeakMap();
          request.capabilityReplies.set(reply, token);
        }
        if (charged) return true;
        if (typeof mode !== "object" || !("charged" in mode)) return true;
        const status = this.#pollStatus(reply);
        return !status || terminalJobStatuses.has(status);
      },
    );
  }

  // The wait retains its latest observation. Return a bulky one immediately
  // rather than park a full response in every sleeping waiter.
  #pollStatus(reply: unknown) {
    const status =
      statusReply.safeParse(reply).data?.result.structuredContent.result.job
        .status;
    if (
      status &&
      Buffer.byteLength(JSON.stringify(reply)) <=
        this.#slots.limits.ordinaryBytes
    )
      return status;
    return undefined;
  }

  // A cached native completion can still produce a full-size MCP response.
  async cached<T>(
    token: ConnectionAuthorization,
    signal: AbortSignal,
    read: () => T,
    bytes: number,
  ) {
    const request = this.#request.getStore();
    if (request) {
      request.dispatched = true;
      if ((await this.availability(token, signal)) === "stopped")
        throw new DispatchFailure("LOCKDOWN");
    }
    return this.#run(
      token,
      "mcp:render",
      "work",
      AbortSignal.any([signal, request?.end.signal ?? this.shutdownSignal]),
      request?.deadline ?? performance.now() + this.#slots.limits.timeoutMs,
      false,
      async (_route, timed, _remaining, account) => {
        const waiting = account.read("cached", bytes, timed);
        if (waiting) {
          await waiting;
          timed.throwIfAborted();
          const current = request?.authenticate
            ? request.authenticate()
            : token;
          if (!current || current.id !== token.id)
            throw new DispatchFailure("connection_revoked");
          this.#destination(current, "mcp:render");
        }
        return read();
      },
      () => true,
    );
  }

  // gateway_busy means the operation did not start, so sending it again is
  // safe even for a write. No slot is held between attempts.
  async whenAvailable<T>(
    signal: AbortSignal,
    attempt: () => Promise<T>,
    waitMs = this.#slots.limits.waitMs,
  ): Promise<T> {
    const until = performance.now() + waitMs;
    for (let delayMs = 100; ; delayMs = Math.min(delayMs * 2, 1000)) {
      try {
        return await attempt();
      } catch (error) {
        const left = until - performance.now();
        if (
          !(error instanceof DispatchFailure) ||
          error.code !== "gateway_busy" ||
          left <= 0
        )
          throw error;
        recordCapacity({ capacityWait: "queued" });
        await sleep(Math.min(delayMs, left), signal);
      }
    }
  }

  // Only the individual pull occupies dispatch and file-channel capacity.
  download<T>(
    token: ConnectionAuthorization,
    signal: AbortSignal,
    pull: (
      current: ConnectionAuthorization,
      transport: ConnectionTransport,
      signal: AbortSignal,
      account: ReplyAccount,
    ) => Promise<T>,
    close = false,
  ) {
    return this.#run(
      token,
      "mcp:read",
      "work",
      AbortSignal.any([signal, this.shutdownSignal]),
      performance.now() + this.#slots.limits.timeoutMs,
      close,
      ({ authorization, transport }, signal, _remaining, account) =>
        abortable(signal, () =>
          pull(authorization, transport, signal, account),
        ),
      undefined,
      true,
    );
  }

  async #run<T>(
    token: ConnectionAuthorization,
    scope: RendererMcpScope | null,
    type: DispatchMode,
    signal: AbortSignal,
    deadline: number,
    advisory: boolean | "capabilityProbe",
    send: (
      route: {
        authorization: ConnectionAuthorization;
        transport: ConnectionTransport;
      },
      signal: AbortSignal,
      remainingMs: number,
      account: ReplyAccount,
    ) => Promise<T>,
    retain?: (reply: unknown, charged: boolean) => boolean,
    stream = false,
  ) {
    let route = this.#destination(token, scope);
    const admission =
      advisory === "capabilityProbe"
        ? undefined
        : this.#slots.acquire(
            token.profileId,
            type,
            signal,
            deadline,
            advisory,
          );
    const lease = admission instanceof Promise ? await admission : admission;
    const account = this.#slots.replies.open(
      token.profileId,
      stream ? "stream" : type,
    );
    const release = () => {
      account.release();
      lease?.release();
    };
    let held = false;
    try {
      if (admission instanceof Promise) {
        const authenticate = this.#request.getStore()?.authenticate;
        const current = authenticate ? authenticate() : token;
        if (!current || current.id !== token.id)
          throw new DispatchFailure("connection_revoked");
        route = this.#destination(
          {
            ...token,
            scopes: token.scopes.filter((scope) =>
              current.scopes.includes(scope),
            ),
          },
          scope,
        );
      }
      const remainingMs = Math.min(
        advisory ? 2000 : Infinity,
        Math.ceil(deadline - performance.now()),
      );
      if (remainingMs <= 0 || signal.aborted)
        throw new DispatchFailure("operation_expired");
      const timed = AbortSignal.any([signal, AbortSignal.timeout(remainingMs)]);
      const reply = await send(route, timed, remainingMs, account);
      const request = this.#request.getStore();
      if (
        request &&
        !request.end.signal.aborted &&
        retain?.(reply, account.charged)
      ) {
        request.releases.add(release);
        request.delivery.ready();
        held = true;
      }
      return reply;
    } finally {
      if (!held) release();
    }
  }

  #destination(token: ConnectionAuthorization, scope: RendererMcpScope | null) {
    this.#shutdown.signal.throwIfAborted();
    const now = this.clock();
    const authorization = this.store.authorization(token.id);
    if (
      !authorization ||
      authorization.id !== token.id ||
      !isActiveAuthorization(token, now) ||
      authorization.instanceId !== token.instanceId ||
      authorization.profileId !== token.profileId ||
      authorization.revokedAt !== null ||
      authorization.expiresAt <= now
    )
      throw new DispatchFailure("connection_revoked");
    if (authorization.reauthRequired)
      throw new DispatchFailure("reauthentication_required");
    const transport = this.store.transport(authorization.transportId);
    if (
      !transport ||
      transport.instanceId !== authorization.instanceId ||
      transport.disabledAt !== null
    )
      throw new DispatchFailure("connection_revoked");
    const scopes = token.scopes.filter((scope) =>
      authorization.scopes.includes(scope),
    );
    if (scope && !scopes.includes(scope))
      throw new DispatchFailure("insufficient_scope");
    return { authorization: { ...authorization, scopes }, transport };
  }
}
