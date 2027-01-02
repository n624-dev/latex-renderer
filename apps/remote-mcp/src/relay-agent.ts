import { fontRelayContext } from "./font-relay.js";
import { webFontLinks } from "@latex-renderer/shared/web-fonts";
import {
  brandLinks,
  isolatedName,
  publicBrand,
  storedBrand,
  type Brand,
} from "@latex-renderer/shared";
import { extendedFontRelay } from "@latex-renderer/contracts/font-preparation";
import { assertRequestActive } from "@latex-renderer/database";
import { permissionChoices, chosenScopes } from "./permission-choices.js";
import { consentStyle } from "./consent-style.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  optionalMcpScope,
  attachmentRelayHeader,
  attachmentRelayVersion,
  rendererRelayAgentDownloadPath,
  rendererRelayAgentOperationPath,
  rendererRelayAgentRevokePath,
  rendererRelayDownloadRequestSchema,
  rendererRelayRequestSchema,
  rendererRelayScopesSchema,
} from "@latex-renderer/contracts";
import { aiMessages, permissionList } from "@latex-renderer/shared/ai-messages";
import {
  preferredDisplayLanguages,
  resolveDisplayLocale,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";
import { readBoundedBody } from "@latex-renderer/shared/bounded-body";
import { z } from "zod";
import type { RemoteMcpAppDependencies } from "./app.js";
import { RelayAttachmentReader } from "./relay-attachment.js";
import { LocalRelayGrants } from "./relay-grants.js";
import { dispatchRelayOperation } from "./relay-operations.js";

export const localApprovalPath = "/oauth/relay";
const claimShape = z
  .object({
    id: z.string().max(128),
    nonce: z.string().max(128),
    clientId: z.string().max(2048),
    clientLabel: z.string().max(2048).optional(),
    updateRequired: z.literal(true).optional(),
    scopes: rendererRelayScopesSchema,
    expiresAt: z.number().int(),
  })
  .strict();
const localOperation = rendererRelayRequestSchema.extend({
  attachmentRelay: z.literal(attachmentRelayVersion).optional(),
});
const grantPattern = /^relay_grant_[a-f0-9]{32}$/;

export function loadLocalRelay(
  deps: Pick<
    RemoteMcpAppDependencies,
    | "database"
    | "browserAuth"
    | "mcp"
    | "publicOrigin"
    | "relayDownload"
    | "personalFonts"
  >,
  instanceId: string | undefined,
  environment: NodeJS.ProcessEnv,
) {
  const path = environment.RENDERER_RELAY_AGENT_GRANTS_DB,
    secretFile = environment.RENDERER_RELAY_AGENT_SECRET_FILE;
  const port = environment.RENDERER_RELAY_AGENT_PORT;
  if (path === undefined && secretFile === undefined && port === undefined)
    return undefined;
  if (
    !instanceId ||
    !path ||
    !secretFile ||
    !port ||
    !/^\d{1,5}$/.test(port) ||
    Number(port) < 1 ||
    Number(port) > 65535
  )
    throw new Error("Renderer relay agent settings are incomplete");
  const secret = readFileSync(secretFile, "utf8").trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret))
    throw new Error("Invalid local relay agent secret");
  const grants = new LocalRelayGrants(path);
  return createLocalRelay(deps, {
    instanceId,
    secret,
    agentOrigin: `http://127.0.0.1:${port}`,
    grants,
  });
}

export function createLocalRelay(
  deps: Pick<
    RemoteMcpAppDependencies,
    | "database"
    | "browserAuth"
    | "mcp"
    | "publicOrigin"
    | "relayDownload"
    | "personalFonts"
    | "offlineFonts"
  >,
  options: {
    instanceId: string;
    secret: string;
    agentOrigin: string;
    grants: LocalRelayGrants;
    relayFetch?: typeof fetch;
  },
) {
  const pending = new Map<
    string,
    z.infer<typeof claimShape> & {
      userId: string;
      csrf: string;
      session: string | undefined;
      securityVersion: number;
    }
  >();
  const awaitingApproval = new Set<string>();
  const relayFetch = options.relayFetch ?? fetch;
  async function agent(
    path: "claim" | "approve" | "revoke",
    body: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const result = await relayFetch(
      new URL(`/pair/${path}`, options.agentOrigin),
      {
        method: "POST",
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          ...(path === "claim"
            ? {
                "Relay-Client-Label": "1",
                "Relay-Permission-Choices": "1",
                "Relay-Fonts-Prepare": "1",
              }
            : {}),
          Authorization: `Bearer ${options.secret}`,
        },
        body: JSON.stringify(body),
      },
    );
    if (!result.ok) {
      await result.body?.cancel();
      throw new AgentError(result.status === 426);
    }
    return JSON.parse(
      await readBoundedBody(result, "application/json", 8192),
    ) as unknown;
  }

  async function handle(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    // This route is only mounted when the local agent is configured. Checking
    // availability must not create a form or replace another tab's CSRF cookie.
    if (pathname === localApprovalPath && request.method === "HEAD")
      return new Response(null, {
        status: 204,
        headers: {
          "X-Renderer-Connection-Codes": "available",
          "Cache-Control": "no-store",
        },
      });
    if (
      pathname === rendererRelayAgentOperationPath ||
      pathname === rendererRelayAgentRevokePath ||
      pathname === rendererRelayAgentDownloadPath
    ) {
      if (
        request.method !== "POST" ||
        request.headers.get("Host") !== "127.0.0.1:3104" ||
        !constantEqual(
          request.headers.get("Authorization") ?? "",
          `Bearer ${options.secret}`,
        )
      )
        return new Response(null, { status: 404 });
      if (pathname === rendererRelayAgentRevokePath) {
        const input = z
          .object({ grant: z.string().regex(grantPattern) })
          .strict()
          .safeParse(
            JSON.parse(
              await readBoundedBody(request, "application/json", 1024),
            ) as unknown,
          );
        if (!input.success) return new Response(null, { status: 400 });
        const receipt = deps.offlineFonts?.beforeRevoke(() => {
          const grant = options.grants.lookup(input.data.grant, Date.now());
          if (
            !grant ||
            deps.database.users.get(grant.userId)?.security_version !==
              grant.securityVersion
          )
            return;
          return {
            kind: "agent",
            instanceId: options.instanceId,
            userId: grant.userId,
            grantId: grant.id,
            approved: !awaitingApproval.has(grant.id),
            grants: options.grants,
          };
        });
        const removed = options.grants.revoke(input.data.grant);
        if (removed) deps.personalFonts?.disconnect(input.data.grant);
        return Response.json({ revoked: true, ...(removed && receipt?.()) });
      }
      if (pathname === rendererRelayAgentDownloadPath && deps.relayDownload) {
        const requestData: unknown = JSON.parse(
          await readBoundedBody(request, "application/json", 4096),
        );
        const parsed =
          rendererRelayDownloadRequestSchema.safeParse(requestData);
        if (!parsed.success || parsed.data.instanceId !== options.instanceId)
          return new Response(null, { status: 400 });
        const { grant: grantId, target, offset, limit, transfer } = parsed.data;
        const grant = options.grants.lookup(grantId, Date.now());
        const user = grant && deps.database.users.get(grant.userId);
        if (
          !grant ||
          user?.status !== "active" ||
          user.security_version !== grant.securityVersion
        )
          return Response.json(
            { error: "local_grant_revoked" },
            { status: 401 },
          );
        return Response.json(
          await deps.relayDownload(grant, target, offset, limit, transfer),
        );
      }
      const parsed = (
        deps.personalFonts || deps.offlineFonts
          ? localOperation.or(extendedFontRelay)
          : localOperation
      ).safeParse(
        JSON.parse(
          await readBoundedBody(request, "application/json", 8 * 1024 * 1024),
        ) as unknown,
      );
      if (!parsed.success || parsed.data.instanceId !== options.instanceId)
        return new Response(null, { status: 400 });
      const input = parsed.data,
        grant = options.grants.lookup(input.grant, Date.now());
      const user = grant && deps.database.users.get(grant.userId);
      if (
        !grant ||
        user?.status !== "active" ||
        user.security_version !== grant.securityVersion
      )
        return Response.json({ error: "local_grant_revoked" }, { status: 401 });
      if (
        input.operation.method === "tools/call" &&
        input.operation.name === "verify_relay_grant"
      ) {
        // Approval is final only after the gateway reply reaches this Renderer.
        return Response.json(
          !awaitingApproval.has(grant.id) &&
            input.operation.arguments.profile === grant.userId &&
            input.scopes.every((scope) => grant.scopes.includes(scope)),
        );
      }
      const response = await dispatchRelayOperation({
        handler: deps.mcp,
        ...fontRelayContext(deps, input, {
          kind: "agent" as const,
          instanceId: options.instanceId,
          userId: grant.userId,
          grantId: grant.id,
          approved: !awaitingApproval.has(grant.id),
          grants: options.grants,
        }),
        ...("attachmentRelay" in input &&
          input.attachmentRelay && {
            attachments: new RelayAttachmentReader(
              options.agentOrigin,
              options.secret,
              request.signal,
              relayFetch,
            ),
          }),
        publicOrigin: deps.publicOrigin,
        operation: input.operation,
        userId: grant.userId,
        clientId: grant.id,
        scopes: input.scopes.filter((scope) => grant.scopes.includes(scope)),
        signal: request.signal,
      });
      if (
        input.operation.method === "tools/call" &&
        input.operation.name === "get_renderer_capabilities" &&
        grant.scopes.includes("mcp:render")
      )
        response.headers.set(
          attachmentRelayHeader,
          String(attachmentRelayVersion),
        );
      return response;
    }

    const principal = deps.browserAuth.authenticateSession(request);
    if (!principal)
      return new Response(null, {
        status: 303,
        headers: {
          Location: `/login/?return_to=${encodeURIComponent(localApprovalPath)}`,
          "Cache-Control": "no-store",
        },
      });
    const userId = principal.user.id,
      now = Date.now();
    const cookies = (request.headers.get("Cookie") ?? "")
      .split(";")
      .map((part) => part.trim());
    const cookie = (key: string) =>
      cookies.find((part) => part.startsWith(key + "="))?.slice(key.length + 1);
    const locale = resolveDisplayLocale({
      saved:
        deps.database.users.displayLocale(userId) ??
        cookie("latex_renderer_locale"),
      preferred: preferredDisplayLanguages(
        request.headers.get("Accept-Language") ?? undefined,
      ),
    });
    const messages = aiMessages[locale];
    const text = (key: keyof typeof messages) => html(messages[key]);
    const response = (content: string, status = 200) =>
      page(
        locale,
        content === text("requestExpired")
          ? `<p>${content}</p><p>${text("restartConnection")}</p>`
          : content,
        status,
        publicBrand(storedBrand(deps.database)),
        new URL(deps.publicOrigin).host,
      );
    const identity = (label?: string | null) => {
      if (!label) return `<p>${text("unknownClient")}</p>`;
      for (const key of ["requestedBy", "returnsTo"] as const) {
        if (label.startsWith(key + ":"))
          return `<dl><dt>${text(key)}</dt><dd><strong>${html(label.slice(key.length + 1))}</strong></dd></dl>`;
      }
      // Earlier grants stored the display text without its source.
      return `<p><strong>${html(label)}</strong></p>`;
    };
    const csrfCookie = cookie("relay_csrf") ?? "";
    if (request.method === "GET") {
      const csrf = randomBytes(32).toString("base64url");
      const list = options.grants
        .list(userId, now)
        .map((grant) =>
          form(
            csrf,
            `${identity(grant.clientLabel)}${permissionList(grant.scopes, locale, html, "overview")}<input type="hidden" name="grant" value="${grant.id}"><details><summary>${text("disconnect")}</summary><p>${text("disconnectImpact")}</p><button name="action" value="revoke">${text("disconnect")}</button></details>`,
          ),
        )
        .join("");
      const result = response(
        `${form(csrf, `<div class="field"><label for="code">${text("code")}</label><small id="code-hint">${text("codeHint")}</small><input id="code" aria-describedby="code-hint" name="code" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" required></div><button name="action" value="claim">${text("continue")}</button>`)}${list}`,
      );
      result.headers.append(
        "Set-Cookie",
        `relay_csrf=${csrf}; Path=${localApprovalPath}; Secure; HttpOnly; SameSite=Strict; Max-Age=300`,
      );
      return result;
    }
    if (request.method !== "POST") return response(text("invalidRequest"), 405);
    deps.browserAuth.requireExactOrigin(request);
    const body = await readBoundedBody(
      request,
      "application/x-www-form-urlencoded",
      4096,
    ).catch(() => undefined);
    if (body === undefined) return response(text("invalidRequest"), 400);
    const fields = new URLSearchParams(body);
    if (
      fields.getAll("csrf").length !== 1 ||
      fields.getAll("action").length !== 1 ||
      fields.getAll("claim").length > 1 ||
      !/^[A-Za-z0-9_-]{43}$/.test(csrfCookie) ||
      !constantEqual(fields.get("csrf") ?? "", csrfCookie)
    )
      return response(text("requestExpired"), 403);
    const agentFailure = (error: unknown) =>
      error instanceof AgentError && error.updateRequired
        ? response(text("updateRequired"), 503)
        : response(text("connectionUnavailable"), 503);
    const action = fields.get("action");
    for (const [id, value] of pending)
      if (value.expiresAt <= now) pending.delete(id);
    if (action === "claim") {
      const code = fields.get("code");
      if (!code || !/^\d{8}$/.test(code) || pending.size >= 100)
        return response(text("invalidCode"), 400);
      let result: unknown;
      try {
        result = await agent(
          "claim",
          { code, localProfileId: userId },
          request.signal,
        );
      } catch (error) {
        return agentFailure(error);
      }
      const claim = claimShape.safeParse(result);
      if (!claim.success || claim.data.expiresAt <= now)
        return response(text("invalidCode"), 400);
      pending.set(claim.data.id, {
        ...claim.data,
        expiresAt: Math.min(now + 300_000, claim.data.expiresAt),
        userId,
        csrf: csrfCookie,
        session: principal.session?.token_hash,
        securityVersion: principal.user.security_version,
      });
      const scopes = claim.data.scopes.filter(
        (scope) => !optionalMcpScope(scope),
      );
      const update = claim.data.updateRequired
        ? `<p><strong>${text("updateRequired")}</strong></p>`
        : "";
      const choices = permissionChoices(claim.data.scopes, locale, html);
      return response(
        `${identity(clientLabel(claim.data))}${update}${permissionList(scopes, locale, html, "approval")}${form(csrfCookie, `<input type="hidden" name="claim" value="${html(claim.data.id)}">${choices}<button name="action" value="approve">${text("approve")}</button><a class="btn" href="${localApprovalPath}">${text("denyConnection")}</a>`)}`,
      );
    }
    if (action === "approve") {
      const id = fields.get("claim") ?? "",
        claim = pending.get(id);
      const user = deps.database.users.get(userId);
      if (
        !claim ||
        claim.userId !== userId ||
        claim.session !== principal.session?.token_hash ||
        user?.status !== "active" ||
        claim.securityVersion !== user.security_version ||
        !constantEqual(claim.csrf, csrfCookie)
      )
        return response(text("requestExpired"), 400);
      const scopes = chosenScopes(claim.scopes, fields);
      if (!scopes) return response(text("invalidRequest"), 400);
      if (scopes.length === 0) return response(text("selectPermission"), 400);
      pending.delete(id);
      assertRequestActive();
      const { id: grant, acknowledge } = options.grants.beginApproval(
        userId,
        user.security_version,
        scopes,
        now,
        clientLabel(claim),
      );
      awaitingApproval.add(grant);
      try {
        if (
          (await agent(
            "approve",
            {
              id,
              nonce: claim.nonce,
              localProfileId: userId,
              localGrantId: grant,
              scopes,
            },
            request.signal,
          )) !== true
        )
          throw new Error("Gateway rejected the approval");
        assertRequestActive();
        request.signal.throwIfAborted();
        acknowledge();
      } catch (error) {
        options.grants.revoke(grant, userId);
        return agentFailure(error);
      } finally {
        awaitingApproval.delete(grant);
      }
      return response(text("approved"));
    }
    if (action === "revoke") {
      const grant = fields.get("grant") ?? "";
      if (!grantPattern.test(grant) || !options.grants.revoke(grant, userId))
        return response(text("connectionUnavailable"), 404);
      deps.personalFonts?.disconnect(grant);
      await agent("revoke", { grant }, request.signal).catch(() => undefined);
      return new Response(null, {
        status: 303,
        headers: { Location: localApprovalPath, "Cache-Control": "no-store" },
      });
    }
    return response(text("invalidRequest"), 400);
  }
  return {
    handle,
    idleBlockedUntil: () =>
      Math.max(0, ...Array.from(pending.values(), (claim) => claim.expiresAt)),
    close: () => options.grants.close(),
  };
}

function constantEqual(left: string, right: string): boolean {
  return timingSafeEqual(
    createHash("sha256").update(left).digest(),
    createHash("sha256").update(right).digest(),
  );
}

function html(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ] ?? char,
  );
}

function form(csrf: string, content: string): string {
  return `<form method="post" action="${localApprovalPath}"><input type="hidden" name="csrf" value="${csrf}">${content}</form>`;
}

class AgentError extends Error {
  constructor(readonly updateRequired: boolean) {
    super("The relay agent is unavailable");
  }
}

function clientLabel(claim: z.infer<typeof claimShape>) {
  const url = URL.parse(claim.clientId);
  if (url?.protocol === "https:") return `requestedBy:${url.hostname}`;
  return claim.clientLabel && `returnsTo:${claim.clientLabel}`;
}

function page(
  locale: DisplayLocale,
  content: string,
  status: number,
  brand: Brand,
  host: string,
): Response {
  const title = html(aiMessages[locale].connections);
  return new Response(
    `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} | ${html(isolatedName(brand.name))}</title>${brandLinks(brand)}${webFontLinks(locale, html)}<style>${consentStyle}</style><header><span><img width="22" height="22" alt="" src="${brand.icon ?? "/favicon.svg"}"> <bdi>${html(brand.name)}</bdi></span></header><main><h1>${title}</h1><dl><dt>${html(aiMessages[locale].connectionServer)}</dt><dd><strong><bdi dir="ltr">${html(host)}</bdi></strong></dd></dl>${content}</main></html>`,
    {
      status,
      headers: {
        "Content-Language": locale,
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "same-origin",
        "Content-Security-Policy": `default-src 'none'; img-src 'self'; font-src 'self'; style-src 'self' 'sha256-${createHash("sha256").update(consentStyle).digest("base64")}'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'`,
      },
    },
  );
}
