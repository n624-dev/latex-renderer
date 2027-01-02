import { createHash, X509Certificate } from "node:crypto";
import { endianness } from "node:os";
import { rootCertificates } from "node:tls";
import { vi } from "vitest";
import type {
  DestinationChallenge,
  DestinationEvidence,
  DestinationObserver,
} from "../../deploy/scripts/public-address-return-store.mjs";
import { custom } from "./online-ingress.js";
import { servingTransport } from "./serving-transport.js";

// Only peer identity is simulated here. Use a bundled public PEM for parsing
// and fingerprint comparison. No private key, trust store or network access.
export const certificate = rootCertificates[0] ?? "";
const leaf = new X509Certificate(certificate);
const ip = endianness() === "LE" ? "0100007F" : "7F000001";

export function destinationFixture(
  fault = "",
  oidc: boolean | "both" = false,
  publishAdmin = false,
) {
  const password = oidc !== true;
  const worker = { uid: 901, worker: 123, generationSha256: "a".repeat(64) };
  const serving = vi.fn((publicOrigin: string) => {
    const transport = servingTransport(fault, false, {
      ...custom,
      publicOrigin,
    });
    return {
      ...transport,
      routeWorker: () => ({ ...worker }),
      interfaces: () => ({ lo: [{ address: "127.0.0.1" }] }),
      proc: {
        openSync: () => 1,
        closeSync: vi.fn<(fd: number) => void>(),
        readSync(_fd: number, buffer: Buffer, offset: number) {
          if (offset) return 0;
          const peer = transport.peer.toString(16).toUpperCase();
          return buffer.write(
            `header\n0: ${ip}:20FB ${ip}:${peer} 01 queue timer retry 901 0 789\n`,
          );
        },
        readdirSync: () => ["3"],
        readlinkSync: () => "socket:[789]",
      },
      tlsConnect: () =>
        Object.assign(transport.tlsConnect(), {
          getPeerX509Certificate: () => (fault === "leaf" ? {} : leaf),
        }),
    };
  });
  const request = vi.fn<DestinationObserver["request"]>((url) => {
    const { origin, pathname } = new URL(url);
    const headers = new Headers();
    let status = 200;
    let data: unknown;
    if (pathname === "/auth/config") {
      headers.set(
        "X-Renderer-Access",
        fault === "lockdown" ? "stopped" : "open",
      );
      if (fault === "cookie") headers.set("Set-Cookie", "canary");
      data = {
        backend: "native",
        publicOrigin: fault === "origin" ? "https://stale.example" : origin,
        loginPath:
          fault === "login"
            ? "/bad"
            : password
              ? "/login/"
              : "/auth/oidc/start",
        methods:
          fault === "methods"
            ? []
            : [
                ...(password ? [{ id: "password" }] : []),
                ...(oidc ? [{ id: "oidc", displayName: "OIDC" }] : []),
              ],
      };
    } else if (pathname === "/health/rendering") {
      data =
        fault === "passive"
          ? { status: "ok" }
          : {
              api: true,
              rendering: true,
              worker: fault === "worker" ? "paused" : "idle",
            };
    } else if (pathname.endsWith("/me")) {
      status = fault === pathname ? 200 : 401;
      data = { error: { code: "LOGIN_REQUIRED" } };
    } else if (pathname === "/.well-known/oauth-protected-resource/mcp") {
      data = { resource: origin + "/mcp", authorization_servers: [origin] };
    } else if (pathname === "/.well-known/oauth-authorization-server") {
      data = {
        issuer: fault === "issuer" ? "https://other.example" : origin,
        authorization_endpoint: origin + "/oauth/authorize",
        registration_endpoint: origin + "/oauth/register",
        token_endpoint: origin + "/oauth/token",
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      };
    } else if (pathname === "/mcp") {
      status = 401;
      data = {};
      headers.set(
        "www-authenticate",
        `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
      );
    } else throw new Error("Unexpected public request");
    const response = Response.json(data, { status, headers });
    Object.defineProperty(response, "url", {
      value: fault === "redirected" ? origin : url,
    });
    return Promise.resolve(response);
  });
  function proof(challenge: DestinationChallenge): DestinationEvidence {
    const event = {
      challengeSha256: challenge.challengeSha256,
      at: challenge.issuedAt,
      ownerIdSha256: createHash("sha256").update("user_owner").digest("hex"),
    };
    const session = (method: string) =>
      createHash("sha256")
        .update(challenge.challengeSha256 + method)
        .digest("hex");
    return {
      ...challenge,
      trustedLeaf: leaf.fingerprint256,
      adminApiUrl: publishAdmin ? challenge.origin : null,
      password: password
        ? {
            ...event,
            event: "password-login",
            sessionSha256: session("password"),
          }
        : null,
      oidc: oidc
        ? {
            ...event,
            event: "oidc-callback",
            sessionSha256: session("oidc"),
            clientSha256: createHash("sha256")
              .update(
                JSON.stringify([
                  "https://identity.example.test/tenant",
                  "fixture",
                ]),
              )
              .digest("hex"),
            callback: challenge.origin + "/auth/oidc/callback",
          }
        : null,
      admin: {
        ...event,
        method: "GET",
        url: challenge.origin + "/admin/api/v1/me",
        status: 200,
        role: "owner",
        sessionSha256: session(oidc ? "oidc" : "password"),
      },
    };
  }
  const attest = vi.fn<DestinationObserver["attest"]>((challenge) =>
    Promise.resolve(proof(challenge)),
  );
  return { observer: { serving, request, attest }, proof, worker };
}
