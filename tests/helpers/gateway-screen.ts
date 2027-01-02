import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import type { Page } from "playwright";
import { buffer } from "node:stream/consumers";

import { createGateway } from "../../apps/public-mcp-gateway/src/gateway.js";
import { HttpsCredentialKeys } from "../../apps/public-mcp-gateway/src/https-credential-keys.js";
import { SqliteConnectionStore } from "../../apps/public-mcp-gateway/src/sqlite-connections.js";
import { ingressTlsFixture } from "../fixtures/server-ingress.js";
const clientId = "https://client.example.com/native.json";

export async function startGatewayFixture(host: string) {
  const store = new SqliteConnectionStore(":memory:");
  const key = Buffer.alloc(32, 7);
  const tls = ingressTlsFixture();
  // WebKit follows redirects only from a real server.
  let formOrigin: string | undefined;
  const ingress = createHttpsServer(
    { cert: tls.certificate, key: tls.key },
    (request, response) => void forward(request, response),
  );
  ingress.listen(0, "127.0.0.1");
  await once(ingress, "listening");
  const port = (ingress.address() as AddressInfo).port;
  const origin = `https://localhost:${port}`;
  const gateway = createGateway({
    origin,
    version: "test",
    store,
    secrets: {
      refresh: key,
      pairing: key,
      references: key,
      https: new HttpsCredentialKeys("test", new Map([["test", key]])),
    },
    limits: {
      pending: 5,
      maxBodyBytes: 4096,
      maxSourceBytes: 4096,
      maxResponseBytes: 4096,
      maxDownloadBytes: 4096,
      maxSockets: 2,
      concurrency: 1,
      registrations: 5,
      timeoutMs: 1000,
      attempts: { perTransport: 2, perInstance: 2, total: 5 },
    },
    clientMode: "open",
    dcrRedirectUris: new Set(),
    cimdClients: new Map(),
    allowRegistration: () => false,
    fetchClientMetadata: () =>
      Promise.resolve({
        json: {
          client_id: clientId,
          client_name: "Native",
          redirect_uris: [`http://${host}/callback`],
        },
        cacheControl: undefined,
      }),
  });
  async function forward(request: IncomingMessage, response: ServerResponse) {
    if (request.method === "POST") formOrigin = request.headers.origin;
    const body = await buffer(request);
    const reply = await gateway.fetch(
      new Request(origin + (request.url ?? "/"), {
        method: request.method ?? "GET",
        headers: Object.entries(request.headers).map(
          ([name, value]): [string, string] => [name, String(value)],
        ),
        ...(body.length > 0 && { body }),
      }),
    );
    response.writeHead(reply.status, [...reply.headers].flat());
    response.end(Buffer.from(await reply.arrayBuffer()));
  }

  return {
    origin,
    formOrigin: () => formOrigin,
    authorize(callback: string) {
      return (
        origin +
        "/oauth/authorize?" +
        new URLSearchParams({
          client_id: clientId,
          redirect_uri: callback,
          resource: origin + "/mcp",
          response_type: "code",
          code_challenge_method: "S256",
          code_challenge: "x".repeat(43),
          state: "consent",
        }).toString()
      );
    },
    approve(code: string, selectFonts = false) {
      store.putVerifiedInstance({
        id: "instance",
        publicKey: "instance-key",
      });
      const transport = store.addTransport("instance", {
        kind: "agent",
        publicKey: "agent-key",
      });
      const agent = {
        instanceId: "instance",
        transportId: transport.id,
        publicKey: "agent-key",
      };
      const claim = gateway.pairing.claim(
        agent,
        "local-user",
        code,
        selectFonts,
        selectFonts,
      );
      if (!claim) throw new Error("Missing pairing claim");
      const approved = gateway.pairing.approve(agent, {
        id: claim.id,
        nonce: claim.nonce,
        localProfileId: "local-user",
        localGrantId: "local-grant",
        scopes: selectFonts
          ? ["mcp:read", "mcp:render", "mcp:fonts:prepare"]
          : claim.scopes,
      });
      if (!approved) throw new Error("Pairing approval failed");
    },
    close() {
      ingress.closeAllConnections();
      ingress.close();
      tls.cleanup();
      gateway.closeConnections();
      store.close();
    },
  };
}

/** Use a page with ignoreHTTPSErrors enabled for the fixture certificate. */
export async function openGatewayScreen(
  page: Page,
  screen: "address" | "code" | "approval",
  selectFonts = false,
) {
  const fixture = await startGatewayFixture("127.0.0.1");
  page.once("close", () => fixture.close());
  await page.goto(fixture.authorize("http://127.0.0.1:8090/callback"));
  await page.locator("#renderer").waitFor();
  if (screen === "address") return;
  await page.locator('button[value="pair"]').click();
  const code = await page.locator(".code").innerText();
  if (screen === "code") return;
  fixture.approve(code, selectFonts);
  await page.locator('button[value="status"]').click();
  await page.locator("button[value=approve]").waitFor();
}
