import type { RendererMcpScope } from "../../packages/contracts/src/index.js";
import { createHash } from "node:crypto";
import type { RendererDatabase } from "@latex-renderer/database";
import { RemoteOAuthService } from "../../packages/remote-mcp-core/src/index.js";
import { defined } from "./assert-defined.js";
export const scopes = ["mcp:read", "mcp:render", "mcp:fonts:prepare"] as const;
export const publicOrigin = "https://renderer.example.org";
export const userId = "alice";

export function issueToken(
  db: RendererDatabase,
  granted: readonly RendererMcpScope[] = scopes,
) {
  const resource = publicOrigin + "/mcp";
  const oauth = new RemoteOAuthService(db, publicOrigin, resource);
  const redirectUri = "https://client.example.org/callback";
  const { clientId } = oauth.registerClient({
    clientName: "Test",
    redirectUris: [redirectUri],
  });
  const codeVerifier = "v".repeat(64);
  const redirect = oauth.authorize(userId, {
    clientId,
    redirectUri,
    resource,
    scopes: [...granted],
    codeChallenge: createHash("sha256")
      .update(codeVerifier)
      .digest("base64url"),
  });
  const token = oauth.exchangeAuthorizationCode({
    code: defined(redirect.searchParams.get("code")),
    clientId,
    redirectUri,
    resource,
    codeVerifier,
  });
  return oauth.verifyAccessToken(token.access_token);
}
