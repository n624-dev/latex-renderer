import type { Server } from "node:https";
import { WebSocketServer } from "ws";
import { z } from "zod";
import { rendererRelayVersion } from "@latex-renderer/contracts";
import { RelayRpc } from "@latex-renderer/shared/relay-rpc";

// Strict pair.claim request and response from v1.7.8.
export const legacyRequest = z.object({
  code: z.string().regex(/^\d{8}$/),
  localProfileId: z.string().max(256).min(1),
}).strict();
export const legacyResponse = z.object({
  id: z.string().max(128),
  nonce: z.string().max(128),
  clientId: z.string().max(2048),
  scopes: z.array(z.enum(["mcp:render", "mcp:read", "mcp:cancel", "mcp:delete"])).min(1).max(4),
  expiresAt: z.number().int(),
}).strict();

export function legacyGateway(server: Server, claims: unknown[]) {
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (ws) => {
    const version = rendererRelayVersion;
    ws.send(JSON.stringify({ nonce: "n".repeat(43), version }));
    ws.once("message", () => {
      ws.send(JSON.stringify({ generation: "g".repeat(32), version }));
      const rpc = new RelayRpc((frame) => ws.send(frame), 8192, 2, (method, payload) => {
        if (method !== "pair.claim") throw new Error("Expected pairing");
        claims.push(payload);
        legacyRequest.parse(payload);
        return Promise.resolve({
          id: "claim", nonce: "nonce", clientId: "legacy",
          scopes: ["mcp:read"], expiresAt: Date.now() + 60_000,
        });
      });
      ws.addEventListener("message", ({ data }) => {
        if (typeof data === "string") void rpc.receive(data);
      });
      ws.on("close", () => rpc.close());
    });
  });
  return sockets;
}
