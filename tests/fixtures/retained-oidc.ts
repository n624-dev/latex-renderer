import { createHash, randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

// Simulate both sides of a single authorization. No HTTP listener or fallback.
export async function retainedProvider(
  { issuer, clientId }: { issuer: string; clientId: string },
  retained: string,
  fault = "",
  publicOrigin = "https://renderer.example.test",
) {
  const algorithm = "ES256";
  const { publicKey, privateKey } = await generateKeyPair(algorithm);
  const key = await exportJWK(publicKey);
  const redirect = publicOrigin + "/auth/oidc/callback";
  const code = randomUUID();
  const basic =
    "Basic " + Buffer.from(clientId + ":" + retained).toString("base64");
  const requests: string[] = [];
  let challenge = "";
  let nonce = "";
  let spent = false;
  function interact(url: string) {
    const { searchParams: query } = new URL(url);
    if (
      !url.startsWith(issuer + "/authorize?") ||
      query.get("response_type") !== "code" ||
      query.get("client_id") !== clientId ||
      query.get("redirect_uri") !== redirect ||
      query.get("code_challenge_method") !== "S256" ||
      url.includes(retained)
    )
      throw new Error("Invalid authorization request");
    challenge = query.get("code_challenge") ?? "";
    nonce = query.get("nonce") ?? "";
    const state = query.get("state") ?? "";
    if (fault === "transport") throw new Error(url + code + retained);
    return Promise.resolve({
      code,
      state: fault === "state" ? "other" : state,
      stateCookie: fault === "cookie" ? "other" : state,
      ...(fault === "denied" ? { error: "access_denied" } : {}),
    });
  }
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (init?.redirect !== "error") throw new Error("Unsafe redirect");
    if (url === issuer + "/.well-known/openid-configuration") {
      requests.push("discovery");
      if (fault === "offline") throw new Error(retained);
      return Response.json({
        issuer: fault === "discovery" ? issuer + "/" : issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/keys",
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
      });
    }
    if (url === issuer + "/keys") {
      requests.push("keys");
      return Response.json({ keys: [key] });
    }
    if (url !== issuer + "/token" || init.method !== "POST")
      throw new Error("Unexpected request");
    const body = init.body;
    if (new Headers(init.headers).get("Authorization") !== basic)
      throw new Error("Wrong client credential");
    requests.push("retained");
    if (fault === "rejected")
      return Response.json(
        { error: "invalid_client", error_description: retained },
        { status: 401 },
      );
    if (fault === "unavailable") return new Response(code, { status: 503 });
    if (
      spent ||
      !(body instanceof URLSearchParams) ||
      body.get("grant_type") !== "authorization_code" ||
      body.get("client_id") !== clientId ||
      body.get("code") !== code ||
      body.get("redirect_uri") !== redirect ||
      createHash("sha256")
        .update(body.get("code_verifier") ?? "")
        .digest("base64url") !== challenge ||
      fault === "grant"
    )
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    spent = true;
    if (fault === "missing") return Response.json({ access_token: code });
    const token = await new SignJWT({
      nonce: fault === "nonce" ? "other" : nonce,
      azp: fault === "azp" ? "other" : clientId,
      email: "owner@example.test",
      email_verified: true,
    })
      .setProtectedHeader({ alg: algorithm })
      .setIssuer(fault === "issuer" ? issuer + "/" : issuer)
      .setAudience(fault === "audience" ? "other" : clientId)
      .setSubject(fault === "subject" ? "unregistered" : "fixture-owner")
      .setIssuedAt()
      .setExpirationTime(fault === "short" ? "10s" : "10m")
      .sign(
        fault === "signature"
          ? (await generateKeyPair(algorithm)).privateKey
          : privateKey,
      );
    return Response.json(
      {
        id_token: token,
        ...(fault === "mixed" ? { error: "invalid_grant" } : {}),
      },
      { status: fault === "partial" ? 206 : 200 },
    );
  };
  return { fetchImpl, interact, requests };
}
