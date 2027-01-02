import {
  createPersonalFontTool,
  type PersonalFontToolDependencies,
  type PersonalFontIdentity,
} from "@latex-renderer/renderer-core";
import {
  mayPrepareFonts,
  type PersonalFontToolRequest,
  type PersonalFontToolResult,
} from "@latex-renderer/contracts/personal-font-tool";
import type { RendererMcpScope } from "@latex-renderer/contracts";
import { sha256Hex } from "@latex-renderer/shared";
import { authenticateRemoteFont } from "./font-preparation-grant.js";
import type { RelayPrincipal } from "./font-relay.js";

type Caller =
  | {
      kind: "direct";
      userId: string;
      grantId: string;
      clientId: string;
      accessToken: string;
    }
  | (RelayPrincipal & { scopes: readonly RendererMcpScope[] });

// The HTTP transport is stateless. Bind the retained selection and the
// durable attempt to the same authenticated credential across HTTP requests.
export function createRemotePersonalFonts(
  deps: PersonalFontToolDependencies,
  publicOrigin: string,
) {
  const tool = createPersonalFontTool(deps);
  const { database } = deps;
  const rpcIds = new Map<string, number>();
  const pending = new Map<
    string,
    {
      grantId: string;
      reference: string;
      until: number;
      timer: NodeJS.Timeout;
    }
  >();
  function release(id: string) {
    clearTimeout(pending.get(id)?.timer);
    pending.delete(id);
  }
  function disconnect(grantId: string) {
    for (const [id, item] of pending)
      if (item.grantId === grantId) {
        release(id);
        tool.disconnect(id);
      }
  }

  function current(caller: Caller, publishing: boolean) {
    const { userId, grantId, kind } = caller;
    const securityVersion = database.users.get(userId)?.security_version;
    if (securityVersion === undefined) return;
    const instanceId = caller.kind === "direct" ? undefined : caller.instanceId;
    // Family activation uses a raw SQLite transaction, including the final
    // check after the lookup record is written.
    if (publishing && caller.kind === "agent" && database.raw.isTransaction)
      caller.grants.protectPublication();
    const { credentialId, expiresAt, scopes } = authenticateRemoteFont(
      database,
      caller.kind === "agent"
        ? {
            kind: "agent",
            instanceId: caller.instanceId,
            grants: caller.grants,
          }
        : caller.kind === "https"
          ? { kind: "https", instanceId: caller.instanceId, publicOrigin }
          : { kind: "direct", publicOrigin },
      {
        userId,
        grantId,
        securityVersion,
        target: { ownerUserId: userId, scope: "private", thirdParty: false },
        credential:
          caller.kind === "direct"
            ? caller
            : { ...caller, forwardedScopes: caller.scopes },
      },
      Date.now(),
    );
    const connectionId = sha256Hex(
      JSON.stringify([
        kind,
        instanceId,
        publicOrigin,
        userId,
        securityVersion,
        caller.kind === "agent" ? null : caller.clientId,
        grantId,
        credentialId,
        expiresAt,
      ]),
    );
    const identity: PersonalFontIdentity = {
      kind: "mcp",
      userId,
      securityVersion,
      connectionId,
      scopes: [...new Set(scopes)].sort(),
    };
    return { identity, expiresAt };
  }

  return {
    claimRpc(id: string) {
      const now = performance.now();
      for (const [key, end] of rpcIds) {
        if (end > now) break;
        rpcIds.delete(key);
      }
      if (rpcIds.has(id) || rpcIds.size >= 4096) return false;
      rpcIds.set(id, now + 30_000);
      return true;
    },
    disconnect,
    dispose() {
      rpcIds.clear();
      for (const id of pending.keys()) release(id);
      tool.dispose();
    },
    idleBlockedUntil: () =>
      Math.max(0, ...Array.from(pending.values(), (p) => p.until)),
    async handle(
      caller: Caller,
      input: PersonalFontToolRequest,
      signal: AbortSignal,
      deadline = Infinity,
    ): Promise<PersonalFontToolResult> {
      const denied = {
        status:
          input.action === "confirm" || input.action === "result"
            ? "unknown"
            : "stopped",
      } as const;
      if (caller.kind !== "direct" && !mayPrepareFonts(caller.scopes))
        return denied;
      const end = performance.now() + (deadline - Date.now());
      const read = () => {
        try {
          if (
            !signal.aborted &&
            Date.now() < deadline &&
            performance.now() < end
          )
            return current(caller, input.action === "confirm");
        } catch {
          // Revocation, invalid credentials and unavailable grant stores fail closed.
        }
      };
      const first = read();
      if (!first) return denied;
      const { connectionId } = first.identity;
      const authorize = () => {
        const live = read();
        if (
          live?.identity.connectionId === connectionId &&
          Date.now() < Math.min(deadline, live.expiresAt) &&
          performance.now() < end &&
          !signal.aborted
        )
          return live.identity;
      };
      const result = await tool.handle(input, { authorize, signal });
      if (!authorize()) {
        if ("reference" in result) tool.disconnect(connectionId);
        return denied;
      }
      if (
        "reference" in result &&
        (result.status !== "candidates" || result.candidates.length)
      ) {
        release(connectionId);
        // Core owns selection expiry. Keep the idle server alive while the
        // client chooses, but never keep a selection past its credential.
        const until = Math.min(first.expiresAt, Date.now() + 90_000);
        const timer = setTimeout(
          () => {
            release(connectionId);
            if (Date.now() >= first.expiresAt) tool.disconnect(connectionId);
          },
          Math.max(0, until - Date.now()),
        ).unref();
        pending.set(connectionId, {
          grantId: caller.grantId,
          reference: result.reference,
          until,
          timer,
        });
      } else if (
        (result.status === "committed" ||
          result.status === "cancellation_requested") &&
        "reference" in input &&
        pending.get(connectionId)?.reference === input.reference
      )
        release(connectionId);
      return result;
    },
  };
}
export type RemotePersonalFonts = ReturnType<typeof createRemotePersonalFonts>;
