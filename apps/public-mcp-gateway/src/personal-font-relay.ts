import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  mayPrepareFonts,
  personalFontToolRequest,
  personalFontToolReply,
  personalFontToolResult,
  type PersonalFontToolRequest,
} from "@latex-renderer/contracts/personal-font-tool";
import type {
  ConnectionAuthorization,
  ConnectionStore,
} from "./connections.js";
import { fontTransport, type FontRoute } from "./font-relay-transport.js";
import type { GatewayOAuthTokens } from "./oauth-tokens.js";
import { preparedFontKind, type RelayReferences } from "./relay-references.js";
import type { RendererDispatch } from "./renderer-dispatch.js";

type Locale = Parameters<typeof personalFontToolReply>[0];

export function createPersonalFontRelay(
  store: ConnectionStore,
  dispatch: RendererDispatch,
  references: RelayReferences,
  tokens: GatewayOAuthTokens,
  routeFor: (authorization: ConnectionAuthorization) => FontRoute | undefined,
) {
  const channels = new WeakMap<object, string>();
  return (auth: ConnectionAuthorization, token: string) => {
    const route = routeFor(auth);
    const access = tokens.authenticate(token, true);
    if (
      !route ||
      !access ||
      !mayPrepareFonts(access.scopes) ||
      !isDeepStrictEqual({ ...auth, expiresAt: access.expiresAt }, access)
    )
      return;
    const transport = fontTransport(store, dispatch, access, tokens.clock, () =>
      isDeepStrictEqual(tokens.authenticate(token, true), access),
    );
    const open = (signal: AbortSignal, args: Record<string, unknown>) =>
      transport.open(
        route,
        randomUUID(),
        args,
        signal,
        access.expiresAt,
        access.expiresAt,
        "personal",
      );

    // Files may reconnect without replacing the control channel. Pin the
    // actual files session or the exact HTTPS credential, including reseals.
    const files = route.files;
    if (files && !channels.has(files)) channels.set(files, randomUUID());
    const binding = [
      preparedFontKind(auth),
      store.profile(auth.profileId)?.localProfileId,
      route.connectionId,
      files && channels.get(files),
      route.source.kind === "https" && route.source.envelope,
    ];
    const kind = (digest: string) =>
      JSON.stringify(["personal-selection", ...binding, digest]);
    return {
      async available(signal: AbortSignal) {
        return !!(await open(signal, {}));
      },
      parse(args: Record<string, unknown>) {
        const input = references.arguments(auth, args);
        if (
          typeof input.reference === "string" &&
          typeof input.digest === "string"
        )
          input.reference = references.open(
            auth,
            kind(input.digest),
            input.reference,
          );
        return personalFontToolRequest.safeParse(input);
      },
      async call(
        locale: Locale,
        input: PersonalFontToolRequest,
        signal: AbortSignal,
      ) {
        const session = await open(signal, input);
        if (!session) return;
        const value = await session.send().catch(() => undefined);
        const result = personalFontToolResult.parse(
          value ?? { status: "unknown" },
        );
        if (
          (result.status === "candidates" &&
            (input.action !== "search" || input.source !== result.source)) ||
          (result.status === "committed" &&
            input.action !== "confirm" &&
            input.action !== "result") ||
          (result.status === "cancellation_requested" &&
            input.action !== "cancel") ||
          ((result.status === "choices" ||
            result.status === "confirmation_required") &&
            input.action !== "preview" &&
            (input.action !== "select" || input.reference !== result.reference))
        )
          return;
        const reply = personalFontToolReply(locale, result);
        if ("reference" in result)
          result.reference = references.seal(
            auth,
            kind(result.digest),
            result.reference,
          );
        if (result.status === "committed")
          result.fontIds = result.fontIds.map((id) =>
            references.seal(auth, preparedFontKind(auth), id),
          );
        return {
          ...reply,
          structuredContent: { ...reply.structuredContent, result },
        };
      },
    };
  };
}
