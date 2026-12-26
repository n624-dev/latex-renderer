import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parseGatewayClientConfig } from "../apps/public-mcp-gateway/src/client-config.js";
import {
  createPeerRateLimiter,
  peerKey,
} from "../apps/public-mcp-gateway/src/rate-limit.js";

const origin = "https://gateway.example.com";
const chatGpt = {
  id: "https://chatgpt.com/oauth/client.json",
  jwksUri: "https://chatgpt.com/oauth/jwks.json",
  redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
};
const claude = {
  id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
  redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
};

describe("gateway client file", () => {
  it("treats a file without a mode as restricted and says so", () => {
    const config = parseGatewayClientConfig(
      { dcr: chatGpt.redirectUris, cimd: [chatGpt] },
      origin,
    );
    expect(config.mode).toBe("restricted");
    expect(config.warnings).toHaveLength(1);
    expect(config.warnings[0]).toContain('"mode"');
    expect([...config.dcrRedirectUris]).toEqual(chatGpt.redirectUris);
    expect(config.cimdClients.get(chatGpt.id)).toEqual({
      jwksUri: chatGpt.jwksUri,
      redirectUris: new Set(chatGpt.redirectUris),
    });
  });

  it("keeps callbacks with reserved response parameters only in legacy files", () => {
    const uri = "http://localhost/callback?state=old";
    const redirectUris = [
      ...claude.redirectUris,
      "https://claude.ai/callback?code=old",
    ];
    const cimd = [{ ...claude, redirectUris }];
    const config = parseGatewayClientConfig({ dcr: [uri], cimd }, origin);
    expect(config.dcrRedirectUris.has(uri)).toBe(true);
    expect(config.cimdClients.get(claude.id)?.redirectUris).toEqual(
      new Set(redirectUris),
    );
    expect(config.warnings[1]).toMatch(/dcr\[0\].*reserved OAuth response/);
    expect(config.warnings[3]).toMatch(/cimd\[0\].*reserved OAuth response/);
    for (const mode of ["open", "restricted"]) {
      expect(() =>
        parseGatewayClientConfig({ mode, dcr: [uri] }, origin),
      ).toThrow(/dcr\[0\].*reserved OAuth response/);
      expect(() => parseGatewayClientConfig({ mode, cimd }, origin)).toThrow(
        /cimd\[0\].*reserved OAuth response/,
      );
    }
  });

  it("names loopback callbacks that a file without a mode cannot use", () => {
    const loopback = "http://127.0.0.1/callback";
    const redirectUris = [...chatGpt.redirectUris, loopback];
    const file = {
      dcr: redirectUris,
      cimd: [
        { ...chatGpt, redirectUris },
        { ...claude, redirectUris: [loopback] },
      ],
    };
    const { warnings } = parseGatewayClientConfig(file, origin);
    expect(warnings.slice(1)).toEqual([
      expect.stringMatching(/^dcr\[1\] lists a loopback callback/),
      expect.stringMatching(/^cimd\[0\] lists a loopback callback/),
    ]);
    expect(
      parseGatewayClientConfig({ ...file, mode: "restricted" }, origin)
        .warnings,
    ).toEqual([]);
  });

  it("reads the shipped example as an open configuration with pinned hosted clients", async () => {
    const example: unknown = JSON.parse(
      await readFile(
        new URL("../deploy/public-mcp/clients.json.example", import.meta.url),
        "utf8",
      ),
    );
    const config = parseGatewayClientConfig(example, origin);
    expect(config.mode).toBe("open");
    expect(config.warnings).toEqual([]);
    expect(config.cimdClients.get(chatGpt.id)?.jwksUri).toBe(chatGpt.jwksUri);
    // The unsigned Claude client is listed without a key URL.
    expect(config.cimdClients.get(claude.id)).toEqual({
      redirectUris: new Set(claude.redirectUris),
    });
    expect([...config.dcrRedirectUris]).toEqual([
      ...chatGpt.redirectUris,
      ...claude.redirectUris,
    ]);
  });

  it("lets restricted mode list only unsigned CIMD clients and loopback callbacks", () => {
    const config = parseGatewayClientConfig(
      {
        mode: "restricted",
        cimd: [
          claude,
          {
            id: "https://claude.ai/oauth/claude-code-client-metadata",
            redirectUris: [
              "http://localhost/callback",
              "http://127.0.0.1/callback",
            ],
          },
        ],
      },
      origin,
    );
    expect(config.warnings).toEqual([]);
    expect(config.dcrRedirectUris.size).toBe(0);
    expect(config.cimdClients.size).toBe(2);
  });

  it("accepts an open file without entries and refuses an empty restricted file", () => {
    expect(parseGatewayClientConfig({ mode: "open" }, origin)).toMatchObject({
      mode: "open",
      warnings: [],
    });
    expect(() =>
      parseGatewayClientConfig({ mode: "restricted" }, origin),
    ).toThrow();
    expect(() => parseGatewayClientConfig({}, origin)).toThrow();
  });

  it("supports an explicit loopback callback and exact blocked hosts", () => {
    const loopback = "http://127.0.0.1/callback";
    const config = parseGatewayClientConfig(
      { mode: "open", dcr: [loopback], blockedHosts: ["example.com", "[::1]"] },
      origin,
    );
    expect(config.dcrRedirectUris.has(loopback)).toBe(true);
    expect([...config.blockedHosts]).toEqual(["example.com", "[::1]"]);
  });

  it.each([
    { mode: "open", blockedHosts: ["https://example.com/path"] },
    { mode: "open", dcr: ["http://example.com/callback"] },
    { mode: "open", dcr: [origin + "/callback"] },
    { mode: "open", cimd: [chatGpt, chatGpt] },
    { mode: "open", cimd: [{ ...claude, id: "https://claude.ai/" }] },
    { mode: "open", cimd: [{ ...claude, id: origin + "/client.json" }] },
    {
      mode: "open",
      cimd: [{ ...claude, jwksUri: "https://keys.example.net/jwks.json" }],
    },
    { mode: "open", cimd: [{ ...claude, redirectUris: chatGpt.redirectUris }] },
    {
      mode: "open",
      cimd: [
        { ...claude, redirectUris: ["https://claude.ai/callback#fragment"] },
      ],
    },
    { mode: "public" },
    { mode: "open", unknown: true },
    { mode: "open", dcr: ["not a url"] },
    { mode: "open", cimd: [{ id: claude.id }] },
    { mode: "open", cimd: [{ ...claude, redirectUris: [] }] },
    { mode: "open", cimd: [{ ...claude, secret: "x" }] },
    null,
  ])("refuses a malformed file (%j)", (raw) => {
    expect(() => parseGatewayClientConfig(raw, origin)).toThrow();
  });
});

describe("caller rate limits", () => {
  const from = (address?: string) =>
    new Request("https://gateway.example.com/oauth/authorize", {
      headers: address === undefined ? {} : { "X-Real-IP": address },
    });

  it.each([
    ["198.51.100.7", "198.51.100.7"],
    ["::ffff:198.51.100.7", "198.51.100.7"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:db8:1:2::", "2001:db8:1:2::/64"],
    ["2001:DB8:1:2::9", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
    ["2001:db8:1:2::198.51.100.7", "2001:db8:1:2::/64"],
  ])("groups %s as %s", (address, key) => {
    expect(peerKey(from(address))).toBe(key);
  });

  it.each([undefined, "", "unknown", "198.51.100.7, 203.0.113.1", "1.2.3"])(
    "has no key for a missing or invalid address (%s)",
    (address) => {
      expect(peerKey(from(address))).toBeUndefined();
    },
  );

  it("allows a fixed number of requests per caller and minute", () => {
    let time = 1_800_000_000_000;
    const allow = createPeerRateLimiter({
      perMinute: 2,
      maxPeers: 2,
      clock: () => time,
    });
    expect(allow(from("198.51.100.7"))).toBe(true);
    expect(allow(from("198.51.100.7"))).toBe(true);
    expect(allow(from("198.51.100.7"))).toBe(false);
    expect(allow(from("2001:db8:1:2::1"))).toBe(true);
    expect(allow(from("2001:db8:1:2::2"))).toBe(true);
    expect(allow(from("2001:db8:1:2::3"))).toBe(false);
    // The table of callers is bounded, and an unknown caller is refused.
    expect(allow(from("198.51.100.8"))).toBe(false);
    expect(allow(from())).toBe(false);
    time += 60_000;
    expect(allow(from("198.51.100.8"))).toBe(true);
    expect(allow(from("198.51.100.7"))).toBe(true);
    expect(() =>
      createPeerRateLimiter({ perMinute: 0, maxPeers: 1 }),
    ).toThrow();
  });
});
