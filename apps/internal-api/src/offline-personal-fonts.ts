import type { Handler, Hono } from "hono";
import { fontPreparationScopes } from "@latex-renderer/contracts";
import {
  createOfflinePersonalFonts,
  fontStoreForRequest,
  RendererSourceStore,
  type OfflinePersonalFontSupply,
} from "@latex-renderer/renderer-core";
import {
  AppError,
  DEFAULT_RESOURCE_LIMITS,
  parseBearer,
} from "@latex-renderer/shared";
import type { InternalApiDependencies } from "./types.js";

// The render test mount can install this same handler without a gateway.
export function mountOfflineRenderFonts(
  app: Hono,
  deps: InternalApiDependencies,
  supply: OfflinePersonalFontSupply,
) {
  if (!deps.storageRoot)
    throw new AppError("FONT_UNAVAILABLE", "Font storage is unavailable", 503);
  const limits = deps.sourceLimits ?? DEFAULT_RESOURCE_LIMITS;
  const fonts = createOfflinePersonalFonts(
    deps.database,
    new RendererSourceStore(
      deps.database,
      deps.storageRoot,
      {
        ...limits,
        maxUploadBytes: deps.maxUploadBytes ?? limits.maxUploadBytes,
      },
      deps.maxUserStorageBytes,
    ),
    supply,
  );
  const handler: Handler = async (c) => {
    const token = parseBearer(c.req.header("Authorization"));
    function authenticate() {
      const key = deps.apiKeys.authenticate(token, undefined, {
        recordUsage: false,
      });
      if (
        key.keyKind !== "render" ||
        !fontPreparationScopes.every((scope) => key.scopes.includes(scope))
      )
        throw new AppError(
          "INSUFFICIENT_SCOPE",
          "API key lacks the required scope",
          403,
        );
      return {
        actor: {
          type: "service_account",
          id: key.serviceAccountId,
          userId: key.userId,
        },
        kind: "render" as const,
        securityVersion: key.userSecurityVersion,
        accountVersion: key.serviceAccountSecurityVersion,
        credentialId: key.apiKeyId,
        connectionId: JSON.stringify([
          key.apiKeyId,
          key.userSecurityVersion,
          key.serviceAccountSecurityVersion,
        ]),
      };
    }
    fontStoreForRequest(deps, authenticate().actor, "write");
    return c.json(
      await fonts.handle(
        await c.req.json().catch(() => undefined),
        authenticate,
        c.req.raw.signal,
      ),
    );
  };
  app.post("/internal/v1/fonts/personal-preparation", handler);
  return { handler, dispose: fonts.dispose };
}
