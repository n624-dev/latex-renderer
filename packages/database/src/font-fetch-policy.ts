import {
  localFontPreparationScopes,
  mayPrepareFonts,
} from "@latex-renderer/contracts";
import {
  availableFontPolicy,
  fontFetchPolicySchema,
  type FontFetchPolicy,
  type FontProvider,
} from "@latex-renderer/contracts/font-supply";
import { fontsourceContinuity } from "./font-evidence.js";
import type { RendererDatabase } from "./index.js";
import { assertRequestActive, lockdownGeneration } from "./maintenance.js";
import { assertSourceWritable } from "./source-lifecycle.js";

export const fontFetchPolicyKey = "font_fetch_policy";

// An absent row is the initial installation state, including upgrades.
// Never fill in missing fields of a damaged policy with permissive values.
export function readStoredFontFetchPolicy(
  db: RendererDatabase,
): FontFetchPolicy {
  return fontFetchPolicySchema.parse(
    db.settings.value<unknown>(fontFetchPolicyKey, {
      enabled: false,
      providers: ["google-fonts"],
      allowUsers: false,
      revision: 0,
    }),
  );
}

export function readFontFetchPolicy(db: RendererDatabase): FontFetchPolicy {
  return availableFontPolicy(readStoredFontFetchPolicy(db));
}

// A live authorization for this exact operation, never request data. The
// caller checks the credential, ownership, sharing permission and any update
// lease on every call. A connection change must change connectionId.
export type FontFetchGrant = {
  userId: string;
  securityVersion: number;
  connectionId: string;
} & (
  | { kind: "web"; scope: "private" | "shared" }
  | { kind: "update"; scope: "private" | "shared"; provider: FontProvider }
  | {
      kind: "render" | "mcp";
      scope: "private";
      scopes: readonly string[];
      requestedProvider?: FontProvider;
    }
);

function permitted(grant: FontFetchGrant, admin: boolean) {
  switch (grant.kind) {
    case "web":
    case "update":
      return (
        grant.scope === "private" || (Object.is(grant.scope, "shared") && admin)
      );
    case "render":
      return (
        Object.is(grant.scope, "private") &&
        Array.isArray(grant.scopes) &&
        localFontPreparationScopes.every((s) => grant.scopes.includes(s))
      );
    case "mcp":
      return (
        Object.is(grant.scope, "private") &&
        Array.isArray(grant.scopes) &&
        mayPrepareFonts(grant.scopes)
      );
    default:
      return false;
  }
}

// Create once per operation. Pass enabled to the transport and current to
// each read/acquisition. Repeat current inside the final write transaction.
export function fontFetchAccess(
  db: RendererDatabase,
  authorize: () => FontFetchGrant | undefined,
) {
  function snapshot() {
    try {
      return db.readSnapshot(() => {
        assertRequestActive();
        assertSourceWritable(db);
        const generation = lockdownGeneration(db);
        if (db.readOnly || generation === undefined) return;
        const policy = readFontFetchPolicy(db);
        if (!policy.enabled) return;
        const grant = authorize();
        if (!grant?.connectionId) return;
        const { userId, securityVersion, connectionId, kind, scope } = grant;
        const user = db.users.get(userId);
        if (
          user?.status !== "active" ||
          user.security_version !== securityVersion
        )
          return;
        const admin = user.role === "admin" || user.role === "owner";
        if ((!admin && !policy.allowUsers) || !permitted(grant, admin)) return;
        const continuity = fontsourceContinuity(db.raw);
        const enabled = policy.providers.filter((source) => {
          if (grant.kind === "update" && grant.provider !== source)
            return false;
          // MCP must explicitly search this provider. Document previews and
          // legacy grants cannot implicitly opt into Fontsource.
          if (
            (grant.kind === "render" || grant.kind === "mcp") &&
            grant.requestedProvider &&
            grant.requestedProvider !== source
          )
            return false;
          return (
            source !== "fontsource" ||
            (!continuity.paused &&
              (kind === "update" ||
                (kind === "web" && admin) ||
                ((grant.kind === "render" || grant.kind === "mcp") &&
                  grant.requestedProvider === "fontsource")))
          );
        });
        return {
          enabled,
          binding: JSON.stringify([
            generation,
            policy.revision,
            userId,
            user.role,
            securityVersion,
            connectionId,
            kind,
            scope,
          ]),
          fontsourceGeneration: continuity.generation,
        };
      });
    } catch {
      return;
    }
  }
  const initial = snapshot();
  const enabled: readonly FontProvider[] = Object.freeze(
    initial?.enabled ?? [],
  );
  const active = new Set(enabled);
  function current(source: FontProvider): boolean {
    if (!initial || !active.has(source)) return false;
    const live = snapshot();
    if (!live || live.binding !== initial.binding) {
      active.clear();
      return false;
    }
    if (live.fontsourceGeneration !== initial.fontsourceGeneration)
      active.delete("fontsource");
    for (const provider of active)
      if (!live.enabled.includes(provider)) active.delete(provider);
    return active.has(source);
  }
  return { enabled, current };
}
