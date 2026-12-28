import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import {
  lockdownResponse,
  sleep,
  waitForJobStatus,
} from "@latex-renderer/shared";
import {
  JobStatusSchema,
  rendererMcpToolPolicies,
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

export class DispatchFailure extends Error {
  constructor(
    readonly code:
      | "LOCKDOWN"
      | "insufficient_scope"
      | "connection_revoked"
      | "connection_offline"
      | "operation_expired"
      | "outcome_unknown"
      | "agent_upgrade_required"
      | "attachment_unsupported"
      | "renderer_upgrade_required"
      | "reauthentication_required"
      | "renderer_unavailable"
      | "gateway_busy"
      | "invalid_reference"
      | "invalid_operation",
    readonly field?: string,
  ) {
    super(code);
  }
}

interface DestinationRequest {
  authorization: ConnectionAuthorization;
  transport: ConnectionTransport;
  operation: RendererRelayOperation;
  signal: AbortSignal;
}

export type DispatchTransport = (
  request: DestinationRequest,
) => Promise<unknown>;

export function asRendererTool(name: string): RendererMcpTool | undefined {
  if (name === "verify_attachment_delivery_origin") return undefined;
  return Object.hasOwn(rendererMcpToolPolicies, name)
    ? (name as RendererMcpTool)
    : undefined;
}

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

  close() {
    this.#shutdown.abort();
  }

  // MCP converts handler errors into successful HTTP responses. Preserve
  // the transport refusal, including for resources and native attachments.
  readonly #request = new AsyncLocalStorage<{
    forwarded: boolean;
    stopped: boolean;
  }>();
  #active = 0;
  #activeCancellation = 0;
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
    private readonly capacity: number,
    private readonly clock = Date.now,
  ) {
    if (!Number.isSafeInteger(capacity) || capacity < 1)
      throw new Error("Gateway dispatch capacity is required");
  }

  async serve(
    token: ConnectionAuthorization,
    signal: AbortSignal,
    action: () => Promise<Response>,
  ): Promise<Response> {
    const state = { forwarded: false, stopped: false };
    const response = await this.#request.run(state, action);
    // Discovery, profile and cached replies can be answered entirely here.
    if (!state.forwarded && response.ok)
      state.stopped = (await this.availability(token, signal)) === "stopped";
    if (!state.stopped) return response;
    void response.body?.cancel().catch(() => {});
    return lockdownResponse();
  }

  async toolScopes(token: ConnectionAuthorization, signal: AbortSignal) {
    const probe = await this.availability(token, signal);
    // Older peers omit scopes. Their immutable local approval already
    // capped the stored authorization. A peer can only narrow that ceiling.
    const current = this.store.authorization(token.id);
    if (
      !current ||
      !isActiveAuthorization(current, this.clock()) ||
      probe === "stopped"
    )
      return [];
    return token.scopes.filter(
      (scope) =>
        current.scopes.includes(scope) &&
        (!probe?.scopes || probe.scopes.includes(scope)),
    );
  }

  // Probes are advisory. Older relays, busy dispatch slots and transport
  // failures tell us nothing about access. Actual operations still enforce it.
  private async availability(
    token: ConnectionAuthorization,
    signal: AbortSignal,
  ) {
    try {
      const result = await this.call(
        token,
        {
          method: "tools/call",
          name: "check_renderer_availability",
          arguments: {},
        },
        AbortSignal.any([signal, AbortSignal.timeout(2000)]),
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
  watch(token: ConnectionAuthorization, signal: AbortSignal, stop: () => void) {
    let generation: string | undefined;
    let pending: Promise<void> | undefined;
    let closed = false;
    const poll = async () => {
      const result = await this.availability(token, signal);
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
  ): Promise<unknown> {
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
        if (waiting && this.#activeStatusWaits >= this.capacity)
          throw new DispatchFailure("gateway_busy");
        if (waiting) this.#activeStatusWaits++;
        try {
          let delayMs = waitSeconds === 1 ? 500 : 1000;
          return await waitForJobStatus(
            (readSignal) =>
              this.call(token, { ...operation, arguments: args }, readSignal),
            (reply) =>
              statusReply.safeParse(reply).data?.result.structuredContent.result
                .job.status,
            waitSeconds,
            AbortSignal.any([signal, this.#shutdown.signal]),
            async (waitSignal) => {
              await sleep(delayMs, waitSignal);
              delayMs *= 2;
              return this.#takeStatusFollowUp(token.profileId);
            },
          );
        } finally {
          if (waiting) this.#activeStatusWaits--;
        }
      }
    }
    const now = this.clock();
    const authorization = this.store.authorization(token.id);
    if (
      !authorization ||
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
    const tool =
      operation.method === "tools/call"
        ? asRendererTool(operation.name)
        : undefined;
    const probe =
      operation.method === "tools/call" &&
      operation.name === "check_renderer_availability";
    if (
      !probe &&
      operation.method === "tools/call" &&
      (!tool || tool === "get_profile")
    )
      throw new DispatchFailure("invalid_operation");
    const scope = tool ? rendererMcpToolPolicies[tool].scope : "mcp:read";
    if (!probe && scope && !scopes.includes(scope))
      throw new DispatchFailure("insufficient_scope");
    const cancellation = tool === "cancel_render";
    if (
      (cancellation ? this.#activeCancellation : this.#active) >= this.capacity
    )
      throw new DispatchFailure("gateway_busy");
    if (cancellation) this.#activeCancellation++;
    else this.#active++;
    const request = this.#request.getStore();
    if (request) request.forwarded = true;
    try {
      return await this.transports[transport.endpoint.kind]({
        authorization: { ...authorization, scopes },
        transport,
        operation,
        signal,
      });
    } catch (error) {
      if (error instanceof DispatchFailure) {
        if (request && error.code === "LOCKDOWN") request.stopped = true;
        throw error;
      }
      // Once forwarded, an interrupted write may already have been accepted.
      const retry = tool ? rendererMcpToolPolicies[tool].replay : "read";
      throw new DispatchFailure(
        retry === "read" ? "renderer_unavailable" : "outcome_unknown",
      );
    } finally {
      if (cancellation) this.#activeCancellation--;
      else this.#active--;
    }
  }
}
