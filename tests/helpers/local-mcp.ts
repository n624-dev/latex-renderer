import type { createLatexRendererMcpServer } from "../../apps/mcp-server/src/server.js";

export async function connectLocalMcp(
  server: ReturnType<typeof createLatexRendererMcpServer>,
) {
  let nextId = 0;
  const pending = new Map<
      number,
      {
        resolve: (value: unknown) => void;
        reject: (error: Error) => void;
      }
    >(),
    transport: Parameters<typeof server.connect>[0] = {
      start: () => Promise.resolve(),
      close: () => {
        transport.onclose?.();
        return Promise.resolve();
      },
      send: (message) => {
        if ("id" in message && typeof message.id === "number") {
          const response = pending.get(message.id);
          pending.delete(message.id);
          if ("result" in message) response?.resolve(message.result);
          if ("error" in message)
            response?.reject(new Error(message.error.message));
        }
        return Promise.resolve();
      },
    };
  const request = (method: string, params: Record<string, unknown>) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      transport.onmessage?.({ jsonrpc: "2.0", id, method, params });
    });
  await server.connect(transport);
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "vitest", version: "1.0.0" },
  });
  transport.onmessage?.({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  return request;
}
