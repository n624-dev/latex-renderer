import { isDeepStrictEqual } from "node:util";
import {
  localFontPreparationScopes,
  localFontPreparationGuidance,
} from "@latex-renderer/contracts";
import {
  fontToolRequest,
  fontToolReply,
  fontToolDenied,
  privateFontView,
  type OfflineFontReview,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { inputErrorTexts } from "./input-error-texts.js";
import type { Readable, Writable } from "node:stream";
import type { RendererClient } from "@latex-renderer/api-client";
import type { FontCheckRequest } from "@latex-renderer/contracts";
import {
  observeLocalFontPreparationResult,
  fontPreparationResultSchema,
  localFontConnection,
  localFontLookup,
  localFontPreview,
  type FontPreparationResult,
  type FontPreparationView,
} from "@latex-renderer/contracts/font-preparation";
import { AppError } from "@latex-renderer/shared";
import type { McpServer } from "@modelcontextprotocol/server";
import { startLocalFontRenewal } from "./local-font-renewal.js";

export function watchLocalFontClose(
  server: McpServer,
  stdin: Readable,
  stdout: Writable,
  shutdown: () => void,
) {
  const previous = server.server.onclose;
  server.server.onclose = () => {
    shutdown();
    previous?.();
  };
  stdin.once("end", shutdown);
  stdin.once("close", shutdown);
  stdin.once("error", shutdown);
  stdout.once("error", shutdown);
  stdout.once("close", shutdown);
  return () => {
    stdin.off("end", shutdown);
    stdin.off("close", shutdown);
    stdin.off("error", shutdown);
    stdout.off("error", shutdown);
    stdout.off("close", shutdown);
  };
}

type Post = ReturnType<typeof RendererClient.offlineFontPreparation>;
type Lookup = Pick<FontPreparationView, "reference" | "digest">;
const unknown = { status: "unknown", reason: "failed" } as const;
const rejected = { status: "stopped", reason: "rejected" } as const;

// One instance for one stdio server. No tool registration or network default.
export function attachOfflineLocalFonts(
  server: McpServer,
  post: Post,
  stdin: Readable,
  stdout: Writable,
) {
  const closed = new AbortController();
  const pending = new Map<
    string,
    {
      digest: string;
      view: FontPreparationView;
      confirming: boolean;
      renewal: ReturnType<typeof startLocalFontRenewal>;
    }
  >();
  let connection: Promise<string> | undefined;
  let closing: Promise<void> | undefined;
  const detach = watchLocalFontClose(server, stdin, stdout, () => {
    void close();
  });

  function close() {
    return (closing ??= (async () => {
      detach();
      closed.abort();
      pending.clear();
      try {
        if (connection)
          await post({ action: "disconnect", connectionId: await connection });
      } catch {
        // API expiry remains authoritative even if disconnect is lost.
      }
    })());
  }
  function connect() {
    return (connection ??= post({ action: "connect" }).then(
      (value) => localFontConnection.parse(value).connectionId,
    ));
  }

  async function cancel({ reference, digest }: Lookup) {
    const item = pending.get(reference);
    if (!item || item.digest !== digest) return false;
    pending.delete(reference);
    item.renewal.finish();
    try {
      return (
        (await post(
          {
            action: "cancel",
            connectionId: await connection,
            reference,
            digest,
          },
          closed.signal,
        )) === true
      );
    } catch {
      return false;
    }
  }

  async function preview(
    input: FontCheckRequest,
    signal: AbortSignal,
    display: (view: FontPreparationView) => Promise<void>,
  ) {
    const request = AbortSignal.any([closed.signal, signal]);
    request.throwIfAborted();
    const connectionId = await connect();
    request.throwIfAborted();
    const operation = { connectionId, action: "preview", input };
    let view: ReturnType<typeof localFontPreview.parse>;
    try {
      view = localFontPreview.parse(await post(operation, request));
    } catch (error) {
      // No reference is available to cancel a lost preview reply.
      if (
        !request.aborted &&
        !(error instanceof AppError && error.status < 500)
      )
        await close();
      throw error;
    }
    if (view.status === "stopped") return view;
    const { reference, digest } = view;
    const proof = { connectionId, reference, digest };
    try {
      request.throwIfAborted();
      await display(structuredClone(view));
      request.throwIfAborted();
      if ((await post({ ...proof, action: "delivered" }, request)) !== true)
        throw new Error();
      request.throwIfAborted();
      const renewal = startLocalFontRenewal(
        closed.signal,
        async (sequence, stop) => {
          if (
            (await post({ ...proof, action: "renew", sequence }, stop)) !== true
          )
            throw new Error();
        },
      );
      pending.set(reference, {
        digest,
        renewal,
        view: structuredClone(view),
        confirming: false,
      });
      renewal.signal.addEventListener(
        "abort",
        () => {
          if (!closed.signal.aborted && pending.has(reference))
            void cancel(proof);
        },
        { once: true },
      );
      return view;
    } catch {
      await post({ ...proof, action: "cancel" }, closed.signal).catch(
        () => undefined,
      );
      return { status: "stopped", reason: "cancelled" } as const;
    }
  }

  async function confirm(
    view: FontPreparationView,
    signal: AbortSignal,
  ): Promise<FontPreparationResult> {
    const { reference } = view;
    const item = pending.get(reference);
    if (!item || item.confirming) return rejected;
    item.confirming = true;
    const request = AbortSignal.any([signal, item.renewal.signal]);
    try {
      const reply = await post(
        {
          action: "confirm",
          connectionId: await connection,
          reference,
          digest: item.digest,
          view,
        },
        request,
      );
      if (request.aborted) return unknown;
      return fontPreparationResultSchema.parse(reply);
    } catch {
      await cancel({ reference, digest: item.digest });
      return unknown;
    } finally {
      pending.delete(reference);
      item.renewal.finish();
    }
  }

  async function result({ reference, digest }: Lookup, signal?: AbortSignal) {
    try {
      const request = signal
        ? AbortSignal.any([closed.signal, signal])
        : closed.signal;
      request.throwIfAborted();
      const reply = await post(
        { action: "result", ...localFontLookup.parse({ reference, digest }) },
        request,
      );
      return observeLocalFontPreparationResult(
        !request.aborted && reply === "committed" ? reply : undefined,
      );
    } catch {
      // Only a delivered, authenticated receipt is evidence.
    }
    return "unknown";
  }
  async function run(
    request: ReturnType<typeof fontToolRequest.parse>,
    signal: AbortSignal,
    review: OfflineFontReview,
  ) {
    switch (request.action) {
      case "preview":
        return preview(request.input, signal, (view) =>
          review.display(privateFontView(view)),
        );
      case "cancel":
        return cancel(request);
      case "result":
        return result(request, signal);
      case "confirm": {
        const item = pending.get(request.reference);
        if (
          !item ||
          item.confirming ||
          item.digest !== request.digest ||
          !isDeepStrictEqual(review.take(request.reference), item.view)
        )
          return false;
        return confirm(item.view, signal);
      }
    }
  }
  return { preview, confirm, cancel, result, close, run };
}

export interface OfflineLocalFontOptions {
  post: Post;
  stdin: Readable;
  stdout: Writable;
  review: OfflineFontReview;
  // Reauthenticate the bearer used by post and run missingLocalFontPreparationScopes.
  missingScopes(): readonly (typeof localFontPreparationScopes)[number][];
}
export function offlineLocalFontTool(
  server: McpServer,
  options: OfflineLocalFontOptions,
  locale: DisplayLocale,
) {
  const translate = (text: string) =>
    locale === "en" ? text : (inputErrorTexts[locale][text] ?? text);
  const transport = attachOfflineLocalFonts(
    server,
    options.post,
    options.stdin,
    options.stdout,
  );
  function missing() {
    try {
      return options.missingScopes();
    } catch {
      return localFontPreparationScopes;
    }
  }
  return {
    visible: () => missing().length === 0,
    async call(input: unknown, signal: AbortSignal) {
      const denied = missing();
      if (denied.length)
        return fontToolDenied(localFontPreparationGuidance(denied, translate));
      const request = fontToolRequest.safeParse(input).data;
      if (!request)
        return fontToolDenied(
          translate("The operation failed."),
          "INVALID_ARGUMENT",
        );
      const result = await transport
        .run(request, signal, options.review)
        .catch(() => undefined);
      return fontToolReply(locale, request.action, result);
    },
  };
}
