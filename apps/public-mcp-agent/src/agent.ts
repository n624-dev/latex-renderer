import { agentFontAvailability } from "@latex-renderer/contracts/font-preparation";
import { createHash, timingSafeEqual } from "node:crypto";
import { createAdaptorServer } from "@hono/node-server";
import {
  attachmentReadSchema,
  attachmentRelayHeader,
  attachmentRelayVersion,
  rendererRelayAgentDownloadPath,
  rendererRelayAgentOperationPath,
  rendererRelayAgentRevokePath,
  rendererRelayDownloadRequestSchema,
} from "@latex-renderer/contracts";
import { readBoundedBody } from "@latex-renderer/shared/bounded-body";
import { AgentGatewayConnection } from "./gateway-connection.js";

export function createAgent(
  options: Omit<
    ConstructorParameters<typeof AgentGatewayConnection>[0],
    "execute"
  > & {
    secret: string;
    adminSecret: string;
    localPort: number;
    localFetch?: typeof fetch;
    /** Test-only simulation of an older Agent. */
    offlineFonts?: boolean;
  },
) {
  const localFetch = options.localFetch ?? fetch;
  const connection = new AgentGatewayConnection({
    ...options,
    legacyFontRelay: !!options.localFetch && options.offlineFonts === false,
    execute: executeLocally,
  });

  async function executeLocally(
    method: string,
    payload: unknown,
    signal: AbortSignal,
    availabilityGeneration?: string,
  ): Promise<unknown> {
    const attachment = method === "renderer.attachment.v1";
    const path =
      method === "renderer.call" || attachment
        ? rendererRelayAgentOperationPath
        : method === "renderer.revoke"
          ? rendererRelayAgentRevokePath
          : method === "renderer.download"
            ? rendererRelayAgentDownloadPath
            : undefined;
    if (
      path === undefined ||
      (method === "renderer.download" &&
        !rendererRelayDownloadRequestSchema.safeParse(payload).success)
    )
      throw new Error("Unsupported agent operation");
    const response = await localFetch(`http://127.0.0.1:3104${path}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.secret}`,
      },
      body: JSON.stringify(
        attachment
          ? { ...(payload as object), attachmentRelay: attachmentRelayVersion }
          : payload,
      ),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return {
        relayStatus: response.status,
        ...(response.status === 503 &&
        response.headers.get("X-Renderer-Error") === "LOCKDOWN"
          ? { relayCode: "LOCKDOWN" }
          : {}),
      };
    }
    const reply: unknown = JSON.parse(
      await readBoundedBody(response, "application/json", options.maximumBytes),
    );
    if (availabilityGeneration) {
      const converted = agentFontAvailability(
        reply,
        response.headers,
        availabilityGeneration,
      );
      if (converted) return converted;
      if (reply && typeof reply === "object" && "agentFontRpc" in reply)
        Reflect.deleteProperty(reply, "agentFontRpc");
      return reply;
    }
    if (
      response.headers.get(attachmentRelayHeader) ===
        String(attachmentRelayVersion) &&
      reply &&
      typeof reply === "object"
    )
      return { ...reply, attachmentRelay: attachmentRelayVersion };
    return reply;
  }

  const secret = digest(`Bearer ${options.secret}`);
  const adminSecret = digest(`Bearer ${options.adminSecret}`);
  const server = createAdaptorServer({
    hostname: "127.0.0.1",
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (
        request.headers.get("Host") !== `127.0.0.1:${options.localPort}` ||
        !timingSafeEqual(
          digest(request.headers.get("Authorization") ?? ""),
          pathname === "/agent/retire" ? adminSecret : secret,
        )
      )
        return new Response(null, { status: 404 });
      if (request.method === "GET" && pathname === "/health")
        return Response.json({ online: connection.online });
      if (request.method === "POST" && pathname === "/agent/retire") {
        try {
          return Response.json(
            await connection.call("agent.retire", null, request.signal),
          );
        } catch {
          return Response.json({ error: "agent_unavailable" }, { status: 503 });
        }
      }
      if (request.method === "POST" && pathname === "/attachment/read") {
        try {
          const input = attachmentReadSchema.parse(
            JSON.parse(
              await readBoundedBody(request, "application/json", 1024),
            ) as unknown,
          );
          return Response.json(
            await connection.readAttachment(input, request.signal),
            { headers: { "Cache-Control": "no-store" } },
          );
        } catch {
          return Response.json(
            { error: "ATTACHMENT_UNAVAILABLE" },
            { status: 503 },
          );
        }
      }
      const method =
        pathname === "/pair/claim"
          ? "pair.claim"
          : pathname === "/pair/approve"
            ? "pair.approve"
            : pathname === "/pair/revoke"
              ? "pair.revoke"
              : undefined;
      if (!method || request.method !== "POST")
        return new Response(null, { status: 404 });
      try {
        const value: unknown = JSON.parse(
          await readBoundedBody(request, "application/json", 4096),
        );
        if (method === "pair.claim" && value && typeof value === "object") {
          // Only the Renderer headers and this control session can opt in.
          const claim = value as {
            clientLabel?: unknown;
            permissionChoices?: unknown;
            prepareFonts?: unknown;
          };
          if (
            request.headers.get("Relay-Client-Label") === "1" &&
            connection.supportsClientLabel
          )
            claim.clientLabel = true;
          else delete claim.clientLabel;
          if (
            request.headers.get("Relay-Permission-Choices") === "1" &&
            connection.supportsPermissionChoices
          )
            claim.permissionChoices = true;
          else delete claim.permissionChoices;
          if (
            claim.permissionChoices === true &&
            request.headers.get("Relay-Fonts-Prepare") === "1" &&
            connection.supportsPrepareFonts
          )
            claim.prepareFonts = true;
          else delete claim.prepareFonts;
        }
        const result = await connection.call(method, value, request.signal);
        return Response.json(result);
      } catch {
        return Response.json({ error: "agent_unavailable" }, { status: 503 });
      }
    },
  });
  return { connection, server };
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}
