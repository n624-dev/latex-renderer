import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { RequestOptions } from "node:https";
import { afterEach, expect, it, vi } from "vitest";
import { probeIngressCandidate } from "../deploy/scripts/ingress-candidate-probe.mjs";

const mocks = vi.hoisted(() => ({
  interfaces: vi.fn<() => Record<string, { address: string }[]>>(),
  request: vi.fn<(options: RequestOptions) => EventEmitter>(),
}));
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  networkInterfaces: mocks.interfaces,
}));
vi.mock("node:https", () => ({ request: mocks.request }));
afterEach(() => {
  vi.resetAllMocks();
});

const ipv4 = {
  address: "10.1.2.3",
  network: "10.1.2.0/24",
  host: "127.0.0.1",
  authority: "lan.example:8443",
  servername: "lan.example",
};
const ipv6 = {
  address: "fd12:3456::2",
  network: "fd12:3456::/64",
  host: "::1",
  authority: "[fd12:3456::2]:8443",
  servername: "",
};
it.each([ipv4, ipv6])(
  "binds only allowed requests to $address and never falls back",
  async ({ address, network, host, authority, servername }) => {
    const review = {
      format: 1,
      mode: "standalone",
      publicOrigin: "https://" + authority,
      listenAddress: address,
      accessScope: "lan",
      tlsProvider: "custom",
      allowedNetworks: [network],
    };
    const target = {
      host,
      port: 51000,
      signal: AbortSignal.timeout(2000),
      assertOwned: vi.fn(),
    };
    mocks.interfaces.mockReturnValue({});
    await expect(probeIngressCandidate(review, target)).rejects.toThrow(
      "not assigned",
    );
    expect(mocks.request).not.toHaveBeenCalled();

    mocks.interfaces.mockReturnValue({ lan: [{ address }] });
    mocks.request.mockImplementation((options) => {
      const call = new EventEmitter();
      return Object.assign(call, {
        destroy: vi.fn(),
        end() {
          if (options.localAddress === address) {
            call.emit("error", new Error("EADDRNOTAVAIL"));
            return;
          }
          call.emit(
            "response",
            Object.assign(
              Readable.from([Buffer.from("<title>403 Forbidden</title>")]),
              {
                statusCode: 403,
                headersDistinct: {
                  "strict-transport-security": ["max-age=63072000"],
                },
                complete: true,
                rawTrailers: [],
              },
            ),
          );
        },
      });
    });
    await expect(probeIngressCandidate(review, target)).rejects.toThrow(
      "Candidate request failed",
    );
    const sent = mocks.request.mock.calls.map(([options]) => options);
    expect(sent.map((o) => o.localAddress)).toEqual([
      host,
      host,
      host,
      address,
    ]);
    for (const options of sent) {
      expect(options).toMatchObject({
        hostname: host,
        port: 51000,
        servername,
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
        agent: false,
        method: "GET",
        path: "/api/v1/health",
        headers: { Host: authority, Connection: "close" },
      });
      expect(options.checkServerIdentity).toBeTypeOf("function");
    }
    expect(sent[1]?.headers).toMatchObject({
      "X-Forwarded-For": address,
      "X-Real-IP": address,
    });
    expect(sent[2]?.headers).toMatchObject({
      "X-Latex-Renderer-Lan-Peer": address,
    });
  },
);
