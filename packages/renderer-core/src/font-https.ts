import { AppError } from "@latex-renderer/shared";
import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { retryAfterMs, sleep } from "@latex-renderer/shared/retry";
import {
  matchesPinnedHttpsPeer,
  pinPublicHttps,
} from "@latex-renderer/shared/public-https";
export const fontOrigins = Object.freeze({
  github: "https://api.github.com",
  google: "https://fonts.google.com",
  raw: "https://raw.githubusercontent.com",
  debian: "https://deb.debian.org",
  manifest: "https://data.jsdelivr.com",
  fontsourceApi: "https://api.fontsource.org",
  fontsource: "https://cdn.jsdelivr.net",
});
const directOrigins = new Set<string>(Object.values(fontOrigins));
// Redirect targets are never selectable providers.
export const debianCdnOrigin = "https://cdn-fastly.deb.debian.org";
export const releaseAssetOrigin =
  "https://release-assets.githubusercontent.com";
const catalogueOrigins = new Set<string>([
  fontOrigins.raw,
  fontOrigins.debian,
  fontOrigins.fontsource,
  fontOrigins.fontsourceApi,
  "https://github.com",
  releaseAssetOrigin,
]);
const unavailable = () => new Error("Font source unavailable");

// Process-wide, including retries and redirects. Keep an abandoned DNS
// lookup charged until the OS resolver returns.
export type FontProgress = (state: "waiting" | "fetching") => void;
const messages = {
  FONT_FETCH_CONNECTION: [
    "Cannot reach the font provider. Try again later.",
    503,
  ],
  FONT_FETCH_BUSY: ["Font downloads are busy. Try again later.", 429],
  FONT_FETCH_MISSING: ["Font not found. Choose another font.", 404],
  FONT_FETCH_SIZE: ["The font download is too large.", 413],
  FONT_FETCH_UNSAFE: ["The font failed safety checks.", 422],
  FONT_FETCH_DENIED: ["Font downloads are not allowed.", 403],
} as const;
export function fetchFailure(code: keyof typeof messages) {
  const [message, status] = messages[code];
  return new AppError(code, message, status);
}
export function isFetchFailure(
  error: unknown,
): error is AppError & { code: keyof typeof messages } {
  return error instanceof AppError && Object.hasOwn(messages, error.code);
}

let busy = false;
let pendingLookup = false;
const starts: number[] = [];
const pauseUntil = new Map<string, number>();
const queue = new Set<() => void>();
const queueMs = 300_000;
function wake() {
  if (!busy && !pendingLookup) queue.values().next().value?.();
}
function take() {
  busy = true;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    busy = false;
    wake();
  };
}
// The reviewed catalogue shares the slot and cannot jump ahead of queued additions.
export function beginFontTransfer() {
  if (busy || pendingLookup || queue.size) throw unavailable();
  return take();
}
export function queueFontTransfer(
  signal: AbortSignal,
  progress?: FontProgress,
) {
  signal.throwIfAborted();
  if (!busy && !pendingLookup && !queue.size) return Promise.resolve(take());
  if (queue.size >= 8) throw fetchFailure("FONT_FETCH_BUSY");
  const end = performance.now() + queueMs;
  return new Promise<() => void>((resolve, reject) => {
    const remove = () => {
      queue.delete(start);
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      remove();
      reject(fetchFailure("FONT_FETCH_BUSY"));
      wake();
    };
    const start = () => {
      if (signal.aborted || performance.now() >= end) {
        cancel();
        return;
      }
      remove();
      resolve(take());
    };
    const timer = setTimeout(cancel, queueMs);
    queue.add(start);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      progress?.("waiting");
    } catch {
      cancel();
    }
  });
}

export function pauseFontOrigin(
  origin: string,
  retryAfter: string | undefined,
) {
  const wait = retryAfterMs(retryAfter) ?? 60_000;
  pauseUntil.set(origin, performance.now() + Math.max(1000, wait));
}

// Retry-After applies to the entire origin. Do not hold the slot for an
// arbitrary provider delay or retry an untrusted response automatically.
export async function waitForFontRequest(
  origin: string,
  signal: AbortSignal,
  progress?: FontProgress,
) {
  if (performance.now() < (pauseUntil.get(origin) ?? 0))
    throw fetchFailure("FONT_FETCH_BUSY");
  let waiting = false;
  const deadline = performance.now() + 60_000;
  while (starts.length >= 24) {
    const now = performance.now();
    const ms = (starts[0] ?? now) + 60_000 - now;
    if (ms <= 0) break;
    if (now >= deadline) throw fetchFailure("FONT_FETCH_BUSY");
    if (!waiting) progress?.("waiting");
    waiting = true;
    await sleep(Math.ceil(Math.min(ms, deadline - now)), signal);
  }
  if (waiting) progress?.("fetching");
}

export async function openFontHttps(
  url: URL,
  signal: AbortSignal,
  etag: string | undefined,
  authorized: () => boolean,
  accept?: "application/octet-stream" | "application/json",
  redirectedFrom?: URL,
) {
  signal.throwIfAborted();
  const redirectedDownload =
    accept === "application/octet-stream" &&
    (url.origin === releaseAssetOrigin ||
      (redirectedFrom?.origin === fontOrigins.debian &&
        redirectedFrom.pathname.startsWith("/debian/") &&
        url.href === debianCdnOrigin + redirectedFrom.pathname));
  if (
    redirectedDownload
      ? etag !== undefined
      : !(accept ? directOrigins : catalogueOrigins).has(url.origin)
  )
    throw unavailable();
  const now = performance.now();
  while (starts.length && (starts[0] ?? now) <= now - 60_000) starts.shift();
  if (
    starts.length >= 24 ||
    now < (pauseUntil.get(url.origin) ?? 0) ||
    !authorized()
  )
    throw unavailable();
  starts.push(now);
  const endpoint = await pinPublicHttps(url, url.origin, signal, (pending) => {
    pendingLookup = true;
    const clear = () => {
      pendingLookup = false;
      wake();
    };
    void pending.then(clear, clear);
  });
  if (!endpoint && accept) throw fetchFailure("FONT_FETCH_UNSAFE");
  if (!endpoint || signal.aborted || !authorized()) throw unavailable();
  return new Promise<{ response: IncomingMessage; finished: Promise<boolean> }>(
    (resolve, reject) => {
      let response: IncomingMessage | undefined;
      let sent = false;
      const req = request(
        {
          ...endpoint,
          signal,
          maxHeaderSize: 16384,
          headers: {
            Host: url.host,
            ...(accept && { Accept: accept, "User-Agent": "latex-renderer" }),
            "Accept-Encoding": "identity",
            Connection: "close",
            ...(etag && { "If-None-Match": etag }),
          },
        },
        (incoming) => {
          if (!sent) {
            incoming.destroy();
            reject(unavailable());
            return;
          }
          response = incoming;
          resolve({ response, finished });
        },
      );
      req.once("error", (error) => {
        response?.destroy();
        reject(isFetchFailure(error) ? error : unavailable());
      });
      req.once("upgrade", (_, socket) => {
        socket.destroy();
        reject(unavailable());
      });
      const finished = once(req, "close", { signal }).then(
        () => true,
        () => false,
      );
      void finished.then(() => {
        if (!response) reject(unavailable());
      });
      req.once("socket", (socket) => {
        const trusted = () =>
          "authorized" in socket && socket.authorized === true;
        const submit = () => {
          if (
            signal.aborted ||
            req.destroyed ||
            socket.destroyed ||
            !trusted() ||
            !matchesPinnedHttpsPeer(endpoint, socket) ||
            !authorized()
          ) {
            req.destroy(
              accept ? fetchFailure("FONT_FETCH_UNSAFE") : unavailable(),
            );
            return;
          }
          sent = true;
          req.end();
        };
        if (trusted()) submit();
        else socket.once("secureConnect", submit);
      });
    },
  );
}
