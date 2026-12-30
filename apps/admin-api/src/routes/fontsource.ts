import { Hono, type Context } from "hono";
import { z } from "zod";
import { maintenanceMode } from "@latex-renderer/database";
import {
  confirmFontsourceContinuity,
  previewFontsourceConfirmation,
  type FontsourceConfirmation,
} from "@latex-renderer/renderer-core";
import { AppError, parseBearer } from "@latex-renderer/shared";
import { requireActor } from "../auth/actor.js";
import type { AdminDependencies } from "../types.js";
import { parse, readJson } from "./helpers.js";

const scope = "admin:system:write";
export const fontsourcePreviewSchema = z.strictObject({});
export const fontsourceConfirmSchema = z.strictObject({
  previewToken: z.string().regex(/^[a-f0-9]{64}$/),
});

export async function fontWriteOperation(deps: AdminDependencies, c: Context) {
  const actor = await requireActor(deps, c, scope);
  const request = c.req.raw;
  const db = deps.database;
  return {
    actor,
    db,
    root: deps.storageRoot,
    signal: request.signal,
    // Called synchronously inside both snapshots, including the write lock.
    current(): ReturnType<FontsourceConfirmation["current"]> {
      const mode = maintenanceMode(db);
      if (
        !deps.writeEnabled ||
        db.readOnly ||
        mode === "read-only" ||
        mode === "lockdown"
      )
        throw new AppError(
          "ADMIN_READ_ONLY",
          "Admin API writes are disabled",
          503,
        );
      if (actor.type === "admin_key") {
        const key = deps.apiKeys.authenticate(
          parseBearer(c.req.header("Authorization")),
          scope,
          { recordUsage: false },
        );
        if (
          key.keyKind !== "admin" ||
          key.apiKeyId !== actor.id ||
          key.userId !== actor.userId
        )
          return;
        return { ...actor, securityVersion: key.userSecurityVersion };
      }
      const principal = deps.browserAuth.authenticateSession(request);
      if (!principal?.session || principal.user.id !== actor.userId) return;
      deps.browserAuth.requireMutationCsrf(request, principal);
      return {
        ...actor,
        securityVersion: principal.user.security_version,
        sessionHash: principal.session.token_hash,
      };
    },
  };
}

function refused(error: unknown): never {
  if (error instanceof AppError) throw error;
  throw new AppError(
    "FONTSOURCE_REVIEW_FAILED",
    "Check the status before retrying.",
    409,
  );
}

export function createFontsourceRouter(deps: AdminDependencies) {
  const r = new Hono();
  r.post("/preview", async (c) => {
    const review = await fontWriteOperation(deps, c);
    parse(fontsourcePreviewSchema, await readJson(c));
    const previewToken =
      await previewFontsourceConfirmation(review).catch(refused);
    return c.json({ previewToken });
  });
  r.post("/confirm", async (c) => {
    const review = await fontWriteOperation(deps, c);
    const { previewToken } = parse(fontsourceConfirmSchema, await readJson(c));
    await confirmFontsourceContinuity(review, previewToken).catch(refused);
    return c.json({ fontsourcePaused: false });
  });
  return r;
}
