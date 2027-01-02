import { personalFontToolRequest } from "@latex-renderer/contracts/personal-font-tool";
import type { RemotePersonalFonts } from "./personal-fonts.js";
import {
  fontToolRequest,
  mayPrepareFonts,
  type FontToolRequest,
  type OfflineFontReview,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import { reviewRegistration, takeFontApproval } from "./font-tool.js";
import {
  fontRelaySuccess,
  fontRegistrationBinding,
} from "@latex-renderer/contracts/font-preparation";
import { isDeepStrictEqual } from "node:util";
import type { RendererDatabase } from "@latex-renderer/database";
import type { RendererMcpScope } from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import {
  remoteRegistrationChecks,
  type RemoteFontOperation,
} from "./font-preparation-grant.js";
import {
  createFontRegistrationReplies,
  type FontRegistrationBinding,
} from "./font-preparation-receipt.js";
import type { previewRemoteRegistration } from "./font-registration.js";
import type { LocalRelayGrants } from "./relay-grants.js";

export type RelayPrincipal = {
  instanceId: string;
  grantId: string;
  userId: string;
} & (
  | {
      kind: "https";
      publicOrigin: string;
      accessToken: string;
      clientId: string;
    }
  | { kind: "agent"; grants: LocalRelayGrants; approved: boolean }
);
type Registration = Awaited<ReturnType<typeof previewRemoteRegistration>>;
type Observation = {
  binding: FontRegistrationBinding;
  target: RemoteFontOperation["target"];
  document: RemoteFontOperation["document"];
} & (
  | { read: () => unknown; registration?: never }
  | { registration: Registration; read?: never }
);

// The owner must independently identify exactly one original operation.
// A lookup narrows the search. Only live credentials can establish ownership.
export function offlineRemoteFonts(
  database: RendererDatabase,
  apiEpoch: string,
  resolve: (
    phase: "call" | "revoke",
    principal?: RelayPrincipal,
    lookup?: FontToolRequest,
  ) => Observation | undefined,
  execute: (
    request: Request,
    confirm?: (accepted: unknown) => ReturnType<Registration["confirm"]>,
  ) => Promise<Response>,
  matchesRetry?: (
    rpcId: string,
    originalRpcId: string,
    reference: string,
  ) => boolean,
  tool?: {
    review: OfflineFontReview;
    preview(
      principal: RelayPrincipal,
      input: Extract<FontToolRequest, { action: "preview" }>["input"],
    ): Promise<Registration>;
  },
) {
  const issue = createFontRegistrationReplies(apiEpoch);
  type Execution = {
    identity: Pick<Observation, "binding" | "target" | "document">;
    handle: symbol | undefined;
    originalRpcId: string;
    reference?: string;
  };
  const operations = new Map<string, Execution>();
  const approvals = new Set<string>();
  const ids = new Set<string>();
  const denied = () =>
    new AppError("FORBIDDEN", "Personal font access denied", 403);
  function observe(
    principal: RelayPrincipal,
    phase: "call" | "revoke",
    lookup?: FontToolRequest,
  ) {
    try {
      const observation = resolve(phase, principal, lookup);
      const owner = fontRegistrationBinding.safeParse(
        observation?.binding,
      ).data;
      const user = database.users.get(principal.userId);
      if (
        !observation ||
        !owner ||
        owner.apiEpoch !== apiEpoch ||
        owner.kind !== principal.kind ||
        owner.instanceId !== principal.instanceId ||
        owner.userId !== principal.userId ||
        owner.grantId !== principal.grantId ||
        user?.status !== "active" ||
        user.security_version !== owner.securityVersion ||
        owner.issuedAt > Date.now() ||
        owner.deadline <= owner.issuedAt ||
        owner.receiptExpiresAt <= Date.now() ||
        (principal.kind === "agent" && !principal.approved)
      )
        return;
      const registration = observation.registration;
      if (registration && !isDeepStrictEqual(registration.binding, owner))
        return;
      const read = registration
        ? () => registration.read(owner)
        : observation.read;
      if (typeof read !== "function") return;
      return { ...observation, binding: owner, read };
    } catch {
      return;
    }
  }
  return {
    tool: !!tool,
    async call(
      principal: RelayPrincipal,
      scopes: readonly RendererMcpScope[],
      rpcId: string,
      request: Request,
      args?: unknown,
    ) {
      if (
        ids.has(rpcId) ||
        !mayPrepareFonts(scopes) ||
        (!tool && args && typeof args === "object" && "action" in args)
      )
        throw denied();
      ids.add(rpcId);
      const action = tool ? fontToolRequest.parse(args) : undefined;
      const opened =
        action?.action === "preview"
          ? await tool?.preview(principal, action.input)
          : undefined;
      const original = observe(principal, "call", action);
      if (
        !original ||
        (tool &&
          (!original.registration ||
            (action?.action === "preview" && original.registration !== opened)))
      ) {
        opened?.cancel();
        throw denied();
      }
      const { binding, registration } = original;
      // An expired plan cannot be reopened. The authenticated principal above
      // can still read its durable receipt until the independent read deadline.
      if (tool && registration && action?.action === "result") {
        const value = await reviewRegistration(
          registration,
          action,
          tool.review,
          request.signal,
        );
        return Response.json({ jsonrpc: "2.0", id: rpcId, result: { value } });
      }
      const { instanceId } = principal;
      const checks = remoteRegistrationChecks({
        database,
        signal: request.signal,
        endpoint:
          principal.kind === "agent"
            ? { kind: "agent", instanceId, grants: principal.grants }
            : {
                kind: "https",
                instanceId,
                publicOrigin: principal.publicOrigin,
              },
        current() {
          const live = observe(principal, "call", action);
          if (
            !live ||
            live.registration !== original.registration ||
            !isDeepStrictEqual(live.binding, binding)
          )
            return;
          const { userId, securityVersion, deadline, grantId, connectionId } =
            binding;
          const relay = { instanceId, forwardedScopes: scopes };
          return {
            userId,
            securityVersion,
            deadline,
            grantId,
            connectionId,
            target: live.target,
            document: live.document,
            credential:
              principal.kind === "agent"
                ? { ...relay, kind: "agent", approved: principal.approved }
                : {
                    ...relay,
                    kind: "https",
                    accessToken: principal.accessToken,
                    clientId: principal.clientId,
                  },
          };
        },
      });
      if (registration && !registration.matches(checks.check().digest))
        throw denied();
      const recheck = checks.recheck;
      if (tool && registration && action) {
        if (
          action.action !== "preview" &&
          (registration.view.reference !== action.reference ||
            registration.view.digest !== action.digest)
        )
          throw denied();
        if (action.action !== "confirm") {
          const value = await reviewRegistration(
            registration,
            action,
            tool.review,
            request.signal,
          );
          return Response.json({
            jsonrpc: "2.0",
            id: rpcId,
            result: { value },
          });
        }
      }
      const identity = structuredClone({
        binding,
        document: original.document,
        target: original.target,
      });
      const previous = operations.get(binding.operationId);
      if (previous) {
        if (
          previous.handle !== registration?.identity ||
          !isDeepStrictEqual(previous.identity, identity)
        )
          throw denied();
        recheck();
        // A fresh UUID alone cannot distinguish a retry from a new operation.
        // Only a verified retry may read the record, even after response loss.
        const { originalRpcId, reference } = previous;
        const confirmed =
          reference && matchesRetry?.(rpcId, originalRpcId, reference) === true;
        return Response.json({
          jsonrpc: "2.0",
          id: rpcId,
          result: {},
          ...(confirmed && issue(binding, original.read, Date.now)),
        });
      }
      // Reserve the execution RPC before the first asynchronous step.
      if (approvals.has(binding.requestId)) throw denied();
      if (tool && registration && !takeFontApproval(registration, tool.review))
        return Response.json({
          jsonrpc: "2.0",
          id: rpcId,
          result: { value: false },
        });
      approvals.add(binding.requestId);
      const execution: Execution = {
        identity,
        handle: registration?.identity,
        originalRpcId: rpcId,
      };
      operations.set(binding.operationId, execution);
      if (registration)
        request.signal.addEventListener("abort", registration.cancel, {
          once: true,
        });
      const confirm =
        registration &&
        ((accepted: unknown) =>
          registration.confirm(accepted, () =>
            registration.matches(checks.check().digest),
          ));
      async function run() {
        if (!tool || !registration || !confirm)
          return execute(request, confirm);
        request.signal.throwIfAborted();
        await confirm(registration.view);
        return Response.json({ jsonrpc: "2.0", id: rpcId, result: {} });
      }
      const response = await run();
      if (!response.ok) return response;
      const body: unknown = await response.json();
      recheck();
      if (
        !body ||
        typeof body !== "object" ||
        "fontRegistration" in body ||
        fontRelaySuccess.safeParse(body).data?.id !== rpcId
      )
        throw denied();
      const receipt = issue(binding, original.read, Date.now);
      if (receipt.fontRegistration)
        execution.reference = receipt.fontRegistration.reference;
      return Response.json({ ...body, ...receipt });
    },
    beforeRevoke(identify: () => RelayPrincipal | undefined) {
      try {
        const principal = identify();
        if (!principal) return;
        const original = observe(principal, "revoke");
        if (!original) return;
        const { binding } = original;
        const execution = operations.get(binding.operationId);
        if (
          !execution ||
          execution.handle !== original.registration?.identity ||
          !isDeepStrictEqual(execution.identity, {
            binding,
            document: original.document,
            target: original.target,
          })
        )
          return;
        original.registration?.cancel();
        return () => {
          const live = observe(principal, "revoke");
          if (
            !live ||
            live.registration?.identity !== execution.handle ||
            !isDeepStrictEqual(live.binding, binding)
          )
            return {};
          return issue(binding, live.read, Date.now);
        };
      } catch {
        return;
      }
    },
  };
}
export type OfflineRemoteFonts = ReturnType<typeof offlineRemoteFonts>;
export interface FontRelayContext {
  relay: Pick<OfflineRemoteFonts, "tool" | "call">;
  principal: RelayPrincipal;
  fontRpcId?: string;
}

// Both transports supply a verified local principal and the intersection of
// the two grants. Only the gateway supplies the RPC ID and per-call deadline.
export function fontRelayContext(
  deps: {
    personalFonts?: RemotePersonalFonts;
    offlineFonts?: OfflineRemoteFonts;
  },
  input: {
    grant: string;
    fontRpcId?: string;
    fontDeadline?: number | undefined;
  },
  principal: RelayPrincipal,
): { font?: FontRelayContext } {
  const { personalFonts, offlineFonts } = deps;
  const { fontRpcId, fontDeadline } = input;
  if (!personalFonts) {
    if (!offlineFonts) return {};
    return {
      font: { relay: offlineFonts, principal, ...(fontRpcId && { fontRpcId }) },
    };
  }
  const relay: FontRelayContext["relay"] = {
    tool: true,
    async call(caller, scopes, id, request, args) {
      if (
        !mayPrepareFonts(scopes) ||
        (caller.kind === "agent" && !caller.approved)
      )
        throw new AppError("FORBIDDEN", "Personal font access denied", 403);
      const parsed = personalFontToolRequest.safeParse(args);
      if (!parsed.success || fontDeadline === undefined)
        throw new AppError(
          "INVALID_RELAY_REQUEST",
          "Invalid Renderer relay request",
          400,
        );
      const now = Date.now();
      const deadline = Math.min(fontDeadline, now + 30_000);
      const remaining = deadline - now;
      if (remaining <= 0)
        throw new AppError(
          "RELAY_ACCEPTANCE_EXPIRED",
          "Renderer relay request expired",
          412,
        );
      if (!personalFonts.claimRpc(id))
        throw new AppError("FORBIDDEN", "Personal font access denied", 403);
      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(remaining),
      ]);
      const value = await personalFonts.handle(
        { ...caller, scopes },
        parsed.data,
        signal,
        deadline,
      );
      return Response.json({ jsonrpc: "2.0", id, result: { value } });
    },
  };
  return { font: { relay, principal, ...(fontRpcId && { fontRpcId }) } };
}
