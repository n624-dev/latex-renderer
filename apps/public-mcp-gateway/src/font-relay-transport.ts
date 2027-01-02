import { randomUUID } from "node:crypto";
import {
  fontToolName,
  fontToolScopes,
  type FontToolRequest,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import { fontPreparationViewSchema } from "@latex-renderer/contracts/font-preparation";
import { isDeepStrictEqual } from "node:util";
import {
  rendererRelayScopesSchema,
  type RendererMcpScope,
} from "@latex-renderer/contracts";
import {
  isActiveAuthorization,
  type ConnectionAuthorization,
  type ConnectionStore,
} from "./connections.js";
import {
  fontCancellationAfterDisconnect,
  fontRegistrationDeadline,
} from "./font-preparation-cancellation.js";
import { trackFontRelay } from "./font-relay-cancellation.js";
import { DispatchFailure, type RendererDispatch } from "./renderer-dispatch.js";

type Source =
  | {
      kind: "https";
      envelope: string;
      generation: number;
      mcpUrl: string;
      authorizationId: string;
    }
  | {
      kind: "agent";
      control: object;
      generation: string;
      transportId: string;
      grant: string;
    };

export interface FontRoute {
  connectionId: string;
  source: Source;
  files?: object;
  expiresAt?: number;
  current: () => boolean;
}
export interface FontSend {
  fontRpcId?: string;
  fontDeadline?: number;
  check(
    source: Source,
    scopes: readonly RendererMcpScope[],
    files?: object,
  ): void;
}
export function fontRelayFields(relay: FontSend | undefined, before: number) {
  if (!relay?.fontRpcId) return {};
  return {
    fontRpcId: relay.fontRpcId,
    ...(relay.fontDeadline !== undefined && {
      fontDeadline: Math.min(before, relay.fontDeadline),
    }),
  };
}
export type FontRevoke = (source: Source, reply: unknown) => void;

const required = fontToolScopes;
function authorized(scopes: readonly RendererMcpScope[]) {
  return required.every((scope) => scopes.includes(scope));
}
function same(a: Source, b: Source) {
  return a.kind === "agent" && b.kind === "agent"
    ? a.control === b.control &&
        a.generation === b.generation &&
        a.transportId === b.transportId &&
        a.grant === b.grant
    : isDeepStrictEqual(a, b);
}

// One history per consent in offline tests, one operation per live request.
// Only the transport can attest to the credential or channel it used.
export function fontTransport(
  store: ConnectionStore,
  dispatch: RendererDispatch,
  authorization: ConnectionAuthorization,
  clock: () => number,
  authenticated?: () => boolean,
) {
  const token = structuredClone(authorization);
  const history = new Map<
    string,
    NonNullable<Awaited<ReturnType<typeof trackFontRelay>>>
  >();
  const reserved = new Set<string>();
  const references = new Map<string, string>();
  const stopped = new AbortController();
  const revocations = new Set<FontRevoke>();
  const previews = new Map<
    string,
    {
      digest: string;
      route: FontRoute;
      expiresAt: number;
      confirming: boolean;
    }
  >();
  const transportApi = {
    // Test-only observation of an outstanding, already pinned operation.
    matchesRetry(rpcId: string, originalRpcId: string, reference: string) {
      const operationId = references.get(reference);
      return (
        operationId !== undefined &&
        history
          .get(operationId)
          ?.matchesRetry(rpcId, originalRpcId, reference) === true
      );
    },
    async open(
      route: FontRoute | undefined,
      operationId: string,
      args: Record<string, unknown>,
      signal: AbortSignal,
      expiresAt: number,
      receiptExpiresAt: number,
      mode?: "probe" | "personal" | FontToolRequest["action"],
    ) {
      if (!route || reserved.has(operationId)) return;
      const { id, profileId, instanceId, transportId, localGrantId } = token;
      const transport = store.transport(transportId);
      const profile = store.profile(profileId);
      if (
        !transport ||
        !profile ||
        profile.instanceId !== instanceId ||
        transport.endpoint.kind !== route.source.kind
      )
        return;
      const pinned = { ...route.source };
      const endpoint = transport.endpoint;
      const localProfileId = profile.localProfileId;
      const { current: connected, files: expectedFiles } = route;
      const origin = {
        id,
        profileId,
        instanceId,
        transportId,
        localGrantId,
        operationId,
        kind: route.source.kind,
        connectionId: route.connectionId,
      };
      const abort = AbortSignal.any([signal, stopped.signal]);
      const window = {
        issuedAt: clock(),
        expiresAt: Math.min(
          expiresAt,
          token.expiresAt,
          route.expiresAt ?? Infinity,
        ),
      };
      if (
        window.issuedAt >= window.expiresAt ||
        !Number.isSafeInteger(receiptExpiresAt) ||
        receiptExpiresAt <= window.issuedAt
      )
        return;
      const { deadline } = fontRegistrationDeadline(window);
      let invalid = false;
      let last = window.issuedAt;
      function current() {
        if (invalid) return;
        invalid = true;
        const now = clock();
        const live = store.authorization(id);
        const dest = store.transport(transportId);
        if (
          !abort.aborted &&
          (!authenticated || authenticated()) &&
          now >= last &&
          now < deadline &&
          now < receiptExpiresAt &&
          live &&
          isActiveAuthorization(live, now) &&
          isActiveAuthorization(token, now) &&
          authorized(token.scopes) &&
          authorized(live.scopes) &&
          live.clientId === token.clientId &&
          live.profileId === profileId &&
          live.instanceId === instanceId &&
          live.transportId === transportId &&
          live.localGrantId === localGrantId &&
          dest?.disabledAt === null &&
          dest.instanceId === instanceId &&
          isDeepStrictEqual(dest.endpoint, endpoint) &&
          store.profile(profileId)?.localProfileId === localProfileId &&
          connected()
        ) {
          last = now;
          invalid = false;
          return origin;
        }
        return undefined;
      }
      if (!current()) return;
      if (!mode || mode === "confirm") reserved.add(operationId);
      const request = {
        version: 1 as const,
        instanceId,
        grant: localGrantId,
        scopes: [...token.scopes],
        operation: {
          method: "tools/call" as const,
          name: fontToolName,
          arguments: args,
        },
      };
      async function transmit(
        operation: Parameters<RendererDispatch["call"]>[1],
        fontRpcId?: string,
      ) {
        let verified = false;
        const monitor = new AbortController();
        const live = mode === "personal";
        const signal = live
          ? AbortSignal.any([
              abort,
              monitor.signal,
              AbortSignal.timeout(
                Math.max(
                  0,
                  Math.min(deadline - window.issuedAt, deadline - clock()),
                ),
              ),
            ])
          : abort;
        const unwatch = live && store.watchFontRequest?.(id, monitor);
        // Also detect changes made by another store or a transport refresh.
        const timer = live
          ? setInterval(() => {
              try {
                if (!current()) monitor.abort();
              } catch {
                monitor.abort();
              }
            }, 100)
          : undefined;
        const reply = await dispatch
          .call(token, operation, signal, undefined, {
            ...(live && fontRpcId && { fontDeadline: deadline }),
            ...(fontRpcId && { fontRpcId }),
            check(source, scopes, files) {
              if (
                verified ||
                files !== expectedFiles ||
                !same(pinned, source) ||
                !authorized(scopes) ||
                !current()
              )
                throw new DispatchFailure("connection_revoked");
              verified = true;
            },
          })
          .finally(() => {
            clearInterval(timer);
            if (unwatch) unwatch();
          });
        signal.throwIfAborted();
        if (!Object.is(verified, true) || !current())
          throw new DispatchFailure("connection_revoked");
        return { source: origin, reply };
      }
      const tracker = await trackFontRelay({
        request,
        current,
        signal: abort,
        clock,
        ...window,
        receiptExpiresAt,
        claimReference(reference) {
          if (references.has(reference)) return false;
          references.set(reference, operationId);
          return true;
        },
        probe: async (operation) => {
          const report = await transmit(operation).catch(() => undefined);
          if (!report) return { source: origin, reply: undefined };
          const { reply } = report;
          const scopes =
            reply && typeof reply === "object" && "scopes" in reply
              ? rendererRelayScopesSchema.safeParse(reply.scopes).data
              : undefined;
          if (
            !scopes ||
            !authorized(scopes) ||
            (mode &&
              !(
                reply &&
                typeof reply === "object" &&
                "fontTool" in reply &&
                reply.fontTool === 1
              ))
          )
            return { ...report, reply: undefined };
          return report;
        },
      });
      if (!tracker) return;
      if (!mode || mode === "confirm") history.set(operationId, tracker);
      return {
        async send() {
          const attempt = tracker.send();
          if (!attempt) return;
          try {
            const { source, reply } = await transmit(
              attempt.request.operation,
              attempt.request.fontRpcId,
            );
            const accepted = attempt.accept(source, reply);
            if (
              accepted &&
              reply &&
              typeof reply === "object" &&
              "result" in reply &&
              reply.result &&
              typeof reply.result === "object" &&
              "value" in reply.result
            )
              return reply.result.value;
          } finally {
            attempt.end();
          }
        },
        evidence: () => tracker.evidence(),
        revoked: (source: Source, reply: unknown) => {
          const live = store.authorization(id);
          if (
            live &&
            live.revokedAt !== null &&
            live.clientId === token.clientId &&
            live.profileId === profileId &&
            live.instanceId === instanceId &&
            live.transportId === transportId &&
            live.localGrantId === localGrantId &&
            same(pinned, source) &&
            store.profile(profileId)?.localProfileId === localProfileId
          )
            tracker.revoked(origin, reply);
        },
      };
    },
    async tool(
      live: ConnectionAuthorization,
      route: FontRoute | undefined,
      signal: AbortSignal,
      request?: FontToolRequest,
    ): Promise<unknown> {
      if (!route || !isDeepStrictEqual(token, live)) return;
      const now = clock();
      for (const [reference, item] of previews)
        if (item.expiresAt <= now) previews.delete(reference);
      let deadline = token.expiresAt;
      if (
        request &&
        (request.action === "cancel" || request.action === "confirm")
      ) {
        const item = previews.get(request.reference);
        if (
          !item ||
          item.digest !== request.digest ||
          !item.route.current() ||
          item.route.connectionId !== route.connectionId ||
          item.route.files !== route.files ||
          !same(item.route.source, route.source)
        )
          return;
        deadline = Math.min(deadline, item.expiresAt);
      }
      const operationId = randomUUID();
      const session = await transportApi.open(
        route,
        operationId,
        request ?? {},
        signal,
        deadline,
        token.expiresAt,
        request?.action ?? "probe",
      );
      if (!session) return;
      if (!request) return true;
      const pending =
        request.action === "confirm"
          ? previews.get(request.reference)
          : undefined;
      if (request.action === "confirm") {
        if (!pending || pending.confirming || pending.expiresAt <= clock()) {
          history.delete(operationId);
          return;
        }
        pending.confirming = true;
        revocations.add(session.revoked);
      }
      const value = await session.send();
      // Only an authenticated refusal before execution allows a later decision.
      if (pending && value === false) {
        pending.confirming = false;
        history.delete(operationId);
        revocations.delete(session.revoked);
      }
      if (request.action === "preview") {
        const view = fontPreparationViewSchema.safeParse(value).data;
        if (
          !view ||
          view.details.thirdPartyRender ||
          view.expiresAt <= clock() ||
          previews.has(view.reference)
        )
          return;
        previews.set(view.reference, {
          route,
          digest: view.digest,
          expiresAt: view.expiresAt,
          confirming: false,
        });
        return view;
      }
      if (request.action === "cancel" && value === true)
        previews.delete(request.reference);
      return value;
    },
    revoked(source: Source, reply: unknown) {
      for (const observe of revocations) observe(source, reply);
    },
    cancellation(complete: boolean) {
      const live = store.authorization(token.id);
      if (!live || live.revokedAt === null)
        throw new DispatchFailure("invalid_operation");
      stopped.abort();
      const snapshots = Array.from(history.values(), (entry) =>
        entry.evidence(),
      );
      return fontCancellationAfterDisconnect(live, {
        complete,
        attempts: snapshots.flatMap((item) => item.attempts),
        results: snapshots.flatMap((item) => item.results),
      });
    },
  };
  return transportApi;
}

export { fontTransport as offlineFontTransport };
