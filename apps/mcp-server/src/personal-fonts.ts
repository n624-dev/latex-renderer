import { z } from "zod";
import { localFontPreparationDiagnostic } from "@latex-renderer/contracts";
import {
  localFontConnection,
  localFontPreparationTiming,
} from "@latex-renderer/contracts/font-preparation";
import {
  fontToolDenied,
  personalFontToolReply,
  personalFontToolRequest,
} from "@latex-renderer/contracts/personal-font-tool";
import { clientConnections } from "@latex-renderer/setup-core";
import { AppError, PUBLIC_API_PREFIX } from "@latex-renderer/shared";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import type { McpServer } from "@modelcontextprotocol/server";
import { startLocalFontRenewal } from "./local-font-renewal.js";
import { watchLocalFontClose } from "./local-font-transport.js";

type Target = { origin: string; apiKey: string; name?: string };
const failure = z.object({
  error: z.object({ code: z.string(), details: z.unknown().optional() }),
});
const controlTimeout = () =>
  AbortSignal.timeout(localFontPreparationTiming.renewEveryMs);

async function post(
  target: Target,
  body: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted();
  const response = await fetch(
    new URL(PUBLIC_API_PREFIX + "/fonts/preparation", target.origin),
    {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        Authorization: "Bearer " + target.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
  const value: unknown = await response.json();
  signal.throwIfAborted();
  if (!response.ok) {
    const error = failure.safeParse(value).data?.error;
    const diagnostic =
      error &&
      localFontPreparationDiagnostic(
        error.code,
        response.status,
        error.details,
      );
    throw new AppError(
      diagnostic?.details ? "INSUFFICIENT_SCOPE" : "FORBIDDEN",
      "The operation failed.",
      response.status,
      diagnostic?.details,
    );
  }
  return value;
}

// Resolve through the same profile as render_project. Never transfer a
// connection or a pending call to another origin or a replacement key.
export function localPersonalFonts(
  server: McpServer,
  locale: DisplayLocale,
  translate: (message: string) => string,
) {
  const closed = new AbortController();
  let current: ReturnType<typeof open> | undefined;
  const detach = watchLocalFontClose(
    server,
    process.stdin,
    process.stdout,
    () => {
      detach();
      closed.abort();
    },
  );
  function open(target: Target) {
    const stop = new AbortController();
    const lifetime = AbortSignal.any([closed.signal, stop.signal]);
    const ready = post(
      target,
      { action: "connect" },
      AbortSignal.any([lifetime, controlTimeout()]),
    ).then((value) => {
      const { connectionId } = localFontConnection.parse(value);
      const renewal = startLocalFontRenewal(
        lifetime,
        async (sequence, signal) => {
          const active = await clientConnections().resolve();
          if (
            !matches(active) ||
            (await post(
              target,
              { action: "renew", connectionId, sequence },
              AbortSignal.any([signal, controlTimeout()]),
            )) !== true
          )
            throw new Error();
        },
      );
      renewal.signal.addEventListener(
        "abort",
        () => {
          if (current?.ready === ready) current = undefined;
          void post(
            target,
            { action: "disconnect", connectionId },
            controlTimeout(),
          ).catch(() => undefined);
        },
        { once: true },
      );
      return { connectionId, signal: renewal.signal };
    });
    function matches(active: Target) {
      return (
        target.name === active.name &&
        target.origin === active.origin &&
        target.apiKey === active.apiKey
      );
    }
    return { ready, matches, close: () => stop.abort() };
  }
  async function resolveTarget() {
    closed.signal.throwIfAborted();
    const target = await clientConnections().resolve();
    closed.signal.throwIfAborted();
    if (current && !current.matches(target)) {
      current.close();
      current = undefined;
    }
    return target;
  }
  return {
    async visible(signal: AbortSignal) {
      try {
        const target = await resolveTarget();
        return (
          (await post(
            target,
            { action: "available" },
            AbortSignal.any([signal, closed.signal, controlTimeout()]),
          )) === true
        );
      } catch {
        return false;
      }
    },
    async call(input: unknown, signal: AbortSignal) {
      const parsed = personalFontToolRequest.safeParse(input).data;
      const failed = translate("The operation failed.");
      if (!parsed) return fontToolDenied(failed, "INVALID_ARGUMENT");
      try {
        const target = await resolveTarget();
        signal.throwIfAborted();
        const session = (current ??= open(target));
        if (!session.matches(target))
          return fontToolDenied(failed, "FORBIDDEN");
        const { connectionId, signal: lifetime } = await session.ready.catch(
          (error: unknown) => {
            if (current === session) current = undefined;
            throw error;
          },
        );
        const request = AbortSignal.any([signal, lifetime]);
        request.throwIfAborted();
        const cancel = () => {
          if (parsed.action !== "confirm" || lifetime.aborted) return;
          void post(
            target,
            {
              action: "call",
              connectionId,
              input: { ...parsed, action: "cancel" },
            },
            AbortSignal.any([lifetime, controlTimeout()]),
          ).catch(() => undefined);
        };
        signal.addEventListener("abort", cancel, { once: true });
        try {
          const value = await post(
            target,
            { action: "call", connectionId, input: parsed },
            request,
          );
          return personalFontToolReply(locale, value);
        } catch (error) {
          if (
            error instanceof AppError &&
            (error.status === 401 || error.status === 403)
          )
            session.close();
          throw error;
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      } catch (error) {
        if (error instanceof AppError && error.status < 500) {
          const detail = localFontPreparationDiagnostic(
            error.code,
            error.status,
            error.details,
            translate,
          );
          return fontToolDenied(detail?.message ?? failed, error.code);
        }
        if (parsed.action === "confirm" || parsed.action === "result")
          return personalFontToolReply(locale, { status: "unknown" });
        return fontToolDenied(failed, "FORBIDDEN");
      }
    },
  };
}
