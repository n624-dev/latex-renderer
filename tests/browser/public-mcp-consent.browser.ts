import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";
import { expect, it } from "vitest";
import { createGateway } from "../../apps/public-mcp-gateway/src/gateway.js";
import { HttpsCredentialKeys } from "../../apps/public-mcp-gateway/src/https-credential-keys.js";
import { SqliteConnectionStore } from "../../apps/public-mcp-gateway/src/sqlite-connections.js";
import { ingressTlsFixture } from "../fixtures/server-ingress.js";
import { launchTestBrowser, newTestPage } from "../helpers/browser-engine.js";
import { checkConsentLayout } from "../helpers/browser-layout.js";

const clientId = "https://client.example.com/native.json";

it.each([
  ["127.0.0.1", "deny"],
  ["localhost", "deny"],
  ["[::1]", "deny"],
  ["[::1]", "approve"],
] as const)(
  "delivers a consent decision to %s under the gateway form policy (%s)",
  async (host, decision) => {
    const browser = await launchTestBrowser();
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
      response.end(await reply.text());
    }
    let referrer: string | undefined;
    const listener = createServer((request, response) => {
      referrer = request.headers.referer;
      response.end("Decision received");
    });
    try {
      listener.listen(0, host === "[::1]" ? "::1" : "127.0.0.1");
      await once(listener, "listening");
      const address = listener.address();
      if (!address || typeof address === "string")
        throw new Error("Missing local port");
      const callback = `http://${host}:${address.port}/callback`;
      const page = await newTestPage(browser, {
        ignoreHTTPSErrors: true,
        javaScriptEnabled: false,
      });
      await page.goto(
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
          }).toString(),
      );
      if (decision === "approve") {
        const input = page.getByLabel("Your LaTeX Renderer address");
        expect(await page.locator("details").getAttribute("open")).toBeNull();
        expect(await page.locator("button[value=pair]").isVisible()).toBe(
          false,
        );
        expect(
          await page.locator("button[value=deny]").getAttribute("class"),
        ).toBe("quiet");
        expect(await page.locator("form button").first().innerText()).toBe(
          "Continue",
        );
        await checkConsentLayout(page);
        await input.fill("http://latex.example.com/app/history/");
        await input.press("Enter");
        await page.locator("#address-error").waitFor();
        expect(await input.inputValue()).toBe(
          "http://latex.example.com/app/history/",
        );
        expect(await input.getAttribute("aria-invalid")).toBe("true");
        await input.press("End");
        expect(
          await input.evaluate((el) => getComputedStyle(el).outlineStyle),
        ).not.toBe("none");
        await page.locator("summary").click();
        await checkConsentLayout(page);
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
        await page.locator('button[value="pair"]').click();
        const code = await page.locator(".code").innerText();
        expect(code).toMatch(/^\d{8}$/);
        expect(await page.locator(".code span").innerText()).toBe(
          code.slice(4),
        );
        expect(await page.locator("time").innerText()).toBe("5 minutes");
        expect(await page.locator("time").getAttribute("datetime")).toMatch(
          /Z$/,
        );
        await checkConsentLayout(page);
        const claim = gateway.pairing.claim(agent, "local-user", code);
        if (!claim) throw new Error("Missing pairing claim");
        gateway.pairing.approve(agent, {
          id: claim.id,
          nonce: claim.nonce,
          localProfileId: "local-user",
          localGrantId: "local-grant",
          scopes: claim.scopes,
        });
        await page.locator('button[value="status"]').click();
        await page.locator("button[value=approve]").waitFor();
        expect(await page.locator("dd").allTextContents()).toContain(
          "Signed-in account local-user",
        );
        expect(await page.locator("dd small bdi").innerText()).toBe(
          "local-user",
        );
        expect(await page.locator("main br").count()).toBe(0);
        await checkConsentLayout(page);
      }
      await page
        .locator(`button[value="${decision}"]`)
        .click({ timeout: 5000 });
      await page.waitForURL((url) => url.href.startsWith(callback + "?"), {
        timeout: 5000,
      });
      expect(formOrigin).toBe(origin);
      expect(referrer).toBeUndefined();
      const params = new URL(page.url()).searchParams;
      if (decision === "approve") {
        expect(params.get("code")).toMatch(/^gateway_code_/);
        expect(params.has("error")).toBe(false);
      } else expect(params.get("error")).toBe("access_denied");
      expect(params.get("iss")).toBe(origin);
      expect(params.get("state")).toBe("consent");
      expect(await page.locator("body").textContent()).toContain(
        "Decision received",
      );
      if (decision === "approve") {
        await page.goto(origin + "/oauth/connection");
        const connection = page.locator("section.connection");
        expect(await connection.count()).toBe(1);
        const labels = await connection.locator("dt").allTextContents();
        expect(labels).toEqual(
          expect.arrayContaining([
            "Status",
            "Last successful contact",
            "Permissions",
          ]),
        );
        expect(await connection.innerText()).not.toContain(" · ");
        await checkConsentLayout(page);
        const disconnect = connection.locator("button[value=disconnect]");
        expect(await disconnect.isVisible()).toBe(false);
        await connection.locator("summary").click();
        expect(await disconnect.isVisible()).toBe(true);
        await checkConsentLayout(page);
      }
    } finally {
      listener.closeAllConnections();
      listener.close();
      ingress.closeAllConnections();
      ingress.close();
      tls.cleanup();
      gateway.closeConnections();
      store.close();
      await browser.close();
    }
  },
);
