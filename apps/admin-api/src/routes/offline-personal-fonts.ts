import type { Hono } from "hono";
import {
  createOfflinePersonalFonts,
  fontStoreForRequest,
  RendererSourceStore,
  type OfflinePersonalFontSupply,
} from "@latex-renderer/renderer-core";
import { AppError, effectiveResourceLimits } from "@latex-renderer/shared";
import { requireAppActor } from "../auth/actor.js";
import type { AdminDependencies } from "../types.js";
import { readJson } from "./helpers.js";

export function mountOfflineWebFonts(
  app: Hono,
  deps: AdminDependencies,
  supply: OfflinePersonalFontSupply,
) {
  const fonts = createOfflinePersonalFonts(
    deps.database,
    new RendererSourceStore(
      deps.database,
      deps.storageRoot,
      effectiveResourceLimits(deps),
      deps.maxUserStorageBytes,
    ),
    supply,
  );
  app.post("/app/api/v1/fonts/personal-preparation", async (c) => {
    const owner = await requireAppActor(deps, c);
    const session = new Request(c.req.url, {
      headers: {
        Cookie: c.req.header("Cookie") ?? "",
        "X-Background-Refresh": "1",
      },
    });
    function authenticate() {
      const principal = deps.browserAuth.authenticateSession(session);
      if (!principal?.session || principal.user.id !== owner.userId)
        throw new AppError("FORBIDDEN", "Active account required", 403);
      deps.browserAuth.requireMutationCsrf(c.req.raw, principal);
      return {
        actor: { type: "user", userId: owner.userId, id: owner.id },
        kind: "web" as const,
        securityVersion: principal.user.security_version,
        credentialId: principal.session.token_hash,
        connectionId: "web:" + principal.session.token_hash,
      };
    }
    authenticate();
    fontStoreForRequest(deps, owner, "write");
    return c.json(
      await fonts.handle(await readJson(c), authenticate, c.req.raw.signal),
    );
  });
  return fonts.dispose;
}
