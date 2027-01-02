import {
  fetchFailure,
  isFetchFailure,
  queueFontTransfer,
  type FontProgress,
  waitForFontRequest,
  openFontHttps,
  debianCdnOrigin,
  releaseAssetOrigin,
  pauseFontOrigin,
  fontOrigins as origins,
} from "./font-https.js";
import {
  releaseMetadataSchema,
  type FontSource,
} from "@latex-renderer/contracts/font-supply";
import { AppError, sha256Hex } from "@latex-renderer/shared";

type Origin = keyof typeof origins;
export type Provider = FontSource["source"];
export const MiB = 1024 ** 2;

export function requireSource(ok: unknown): asserts ok {
  if (!ok) throw fetchFailure("FONT_FETCH_UNSAFE");
}

export function blob(bytes: Buffer) {
  return { size: bytes.length, sha256: sha256Hex(bytes) };
}

type ReleaseAsset = { repositoryId: number };
type Binary = boolean | ReleaseAsset | "debian";

function assetLocation(location: string | undefined, repositoryId: number) {
  requireSource(
    location &&
      location.length <= 4096 &&
      location.startsWith(
        releaseAssetOrigin +
          "/github-production-release-asset/" +
          String(repositoryId) +
          "/",
      ) &&
      !/[^!-~]|[#\\]/.test(location),
  );
  const url = new URL(location);
  requireSource(
    url.origin === releaseAssetOrigin &&
      url.href === location &&
      url.search &&
      releaseMetadataSchema.shape.assets.element.shape.redirectPath.safeParse(
        url.pathname.slice(1),
      ).success,
  );
  return url;
}

export type FetchSession = {
  signal: AbortSignal;
  check(): void;
  wait<T>(work: Promise<T>, deadline?: AbortSignal): Promise<T>;
  get(
    host: Origin,
    path: string,
    limit: number,
    exact?: number,
    binary?: Binary,
  ): Promise<Buffer>;
};

// The largest plan is 64 files plus metadata and a manifest.
export function fontRequestBudget() {
  let requests = 0;
  let remaining = 100 * MiB;
  return {
    start(limit: number, exact?: number) {
      if (
        ++requests > 66 ||
        remaining <= 0 ||
        (exact !== undefined && exact > Math.min(limit, remaining))
      )
        throw fetchFailure("FONT_FETCH_SIZE");
      return remaining;
    },
    receive(size: number) {
      if (!Number.isSafeInteger(size) || size < 1 || size > remaining)
        throw fetchFailure("FONT_FETCH_SIZE");
      remaining -= size;
    },
  };
}

// The owner supplies a live decision for this operation. It can fail during
// DNS, TLS, a read, isolated inspection, or just before releasing the result.
export async function withFontFetch<T>(
  caller: AbortSignal,
  allowed: () => boolean,
  run: (session: FetchSession) => Promise<T>,
  progress?: FontProgress,
) {
  let release: (() => void) | undefined;
  const permitted = () => {
    try {
      return Object.is(allowed(), true);
    } catch {
      return false;
    }
  };
  try {
    caller.throwIfAborted();
    if (!permitted()) throw fetchFailure("FONT_FETCH_DENIED");
    release = await queueFontTransfer(caller, progress);
    caller.throwIfAborted();
    if (!permitted()) throw fetchFailure("FONT_FETCH_DENIED");
    progress?.("fetching");
    const timeout = 300_000;
    const signal = AbortSignal.any([caller, AbortSignal.timeout(timeout)]);
    const until = performance.now() + timeout;
    // Only the successful, fully inspected handoff can start this clock.
    const registration: { end?: number } = {};
    const current = () =>
      !signal.aborted && performance.now() < until && permitted();
    const check = () => {
      caller.throwIfAborted();
      if (!permitted()) throw fetchFailure("FONT_FETCH_DENIED");
      if (registration.end !== undefined) {
        if (performance.now() >= registration.end)
          throw fetchFailure("FONT_FETCH_BUSY");
        return;
      }
      if (signal.aborted || performance.now() >= until)
        throw fetchFailure("FONT_FETCH_CONNECTION");
    };
    // A lost reply from the local reader must not outlive the fetch deadline.
    function wait<R>(work: Promise<R>, timeout?: AbortSignal) {
      const deadline = timeout ? AbortSignal.any([signal, timeout]) : signal;
      return new Promise<R>((resolve, reject) => {
        const stop = () => reject(fetchFailure("FONT_FETCH_CONNECTION"));
        deadline.addEventListener("abort", stop, { once: true });
        if (deadline.aborted) stop();
        void work
          .then(resolve, reject)
          .finally(() => deadline.removeEventListener("abort", stop));
      });
    }
    const budget = fontRequestBudget();
    async function get(
      host: Origin,
      path: string,
      limit: number,
      exact?: number,
      binary: Binary = false,
    ) {
      check();
      requireSource(Object.hasOwn(origins, host));
      const origin = origins[host];
      const url = new URL(origin + path);
      const remaining = budget.start(limit, exact);
      requireSource(
        path.startsWith("/") &&
          !path.startsWith("//") &&
          url.origin === origin &&
          url.pathname === path &&
          !url.search &&
          !url.hash &&
          Number.isSafeInteger(limit) &&
          limit > 0 &&
          limit <= 64 * MiB &&
          (exact === undefined ||
            (Number.isSafeInteger(exact) &&
              exact > 0 &&
              exact <= Math.min(limit, remaining))),
      );
      if (binary === "debian")
        requireSource(host === "debian" && path.startsWith("/debian/"));
      if (typeof binary === "object")
        requireSource(
          host === "github" &&
            exact !== undefined &&
            /^\/repos\/[^/]+\/[^/]+\/releases\/assets\/[1-9]\d*$/.test(path),
        );
      const first = await request(url, limit, exact, binary, remaining);
      if (Buffer.isBuffer(first)) return first;
      const file = await request(
        first,
        limit,
        exact,
        true,
        budget.start(limit, exact),
        url,
      );
      requireSource(Buffer.isBuffer(file));
      return file;
    }

    async function request(
      url: URL,
      limit: number,
      exact: number | undefined,
      binary: Binary,
      remaining: number,
      redirectedFrom?: URL,
    ) {
      check();
      const origin = url.origin;
      await waitForFontRequest(origin, signal, progress);
      check();
      const idle = new AbortController();
      const requestSignal = AbortSignal.any([signal, idle.signal]);
      let last = performance.now();
      const timer = setTimeout(() => idle.abort(), 30_000);
      const activity = () => {
        const now = performance.now();
        if (requestSignal.aborted || now - last >= 30_000)
          throw fetchFailure("FONT_FETCH_CONNECTION");
        last = now;
        timer.refresh();
        check();
      };
      try {
        const { response, finished } = await openFontHttps(
          url,
          requestSignal,
          undefined,
          current,
          binary ? "application/octet-stream" : "application/json",
          redirectedFrom,
        );
        try {
          activity();
          const { headers, statusCode: status } = response;
          if (
            status === 429 ||
            (status === 403 &&
              (headers["retry-after"] !== undefined ||
                headers["x-ratelimit-remaining"] === "0")) ||
            status === 503 ||
            ((status === 502 || status === 504) &&
              headers["retry-after"] !== undefined)
          ) {
            pauseFontOrigin(origin, headers["retry-after"]);
            throw fetchFailure("FONT_FETCH_BUSY");
          }
          if (status === 404 || status === 410)
            throw fetchFailure("FONT_FETCH_MISSING");
          if (status === 413) throw fetchFailure("FONT_FETCH_SIZE");
          if (status && status >= 500)
            throw fetchFailure("FONT_FETCH_CONNECTION");
          const length = headers["content-length"];
          const encoding = headers["transfer-encoding"];
          let next: URL | undefined;
          if (status === 302 && typeof binary === "object")
            next = assetLocation(headers.location, binary.repositoryId);
          if (status === 302 && binary === "debian") {
            // Compare before URL parsing can erase ports or dot segments.
            const target = debianCdnOrigin + url.pathname;
            requireSource(headers.location === target);
            next = new URL(target);
          }
          if (next)
            requireSource(response.headersDistinct.location?.length === 1);
          // Redirect bodies count toward the transfer but are never font data.
          const expected = next ? undefined : exact;
          const bodyLimit = Math.min(
            remaining,
            next ? Math.min(limit, 65536) : limit,
          );
          const max = Math.min(bodyLimit, expected ?? limit);
          if (length && /^\d+$/.test(length) && Number(length) > bodyLimit)
            throw fetchFailure("FONT_FETCH_SIZE");
          requireSource(
            (next || (status === 200 && headers.location === undefined)) &&
              headers["content-range"] === undefined &&
              [undefined, "identity"].includes(headers["content-encoding"]) &&
              (length === undefined
                ? encoding === "chunked"
                : encoding === undefined &&
                  ((next && length === "0") || /^[1-9]\d{0,8}$/.test(length)) &&
                  Number(length) <= max &&
                  (expected === undefined || Number(length) === expected)),
          );
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of response as AsyncIterable<Buffer>) {
            activity();
            if (chunk.length > bodyLimit - size)
              throw fetchFailure("FONT_FETCH_SIZE");
            requireSource(
              Buffer.isBuffer(chunk) &&
                chunk.length &&
                chunks.length < 65536 &&
                chunk.length <= max - size,
            );
            size += chunk.length;
            budget.receive(chunk.length);
            chunks.push(Buffer.from(chunk));
          }
          requireSource(
            (next || size) &&
              !Object.keys(response.trailers).length &&
              (length === undefined || Number(length) === size) &&
              (expected === undefined || size === expected) &&
              (await wait(finished, requestSignal)) &&
              response.complete &&
              !response.readableAborted,
          );
          check();
          return next ?? Buffer.concat(chunks, size);
        } finally {
          response.destroy();
        }
      } catch (error) {
        check();
        if (isFetchFailure(error)) throw error;
        throw fetchFailure("FONT_FETCH_CONNECTION");
      } finally {
        clearTimeout(timer);
      }
    }
    check();
    const result = await run({ get, check, signal, wait });
    check();
    registration.end = performance.now() + 120_000;
    return result;
  } catch (error) {
    caller.throwIfAborted();
    if (!permitted()) throw fetchFailure("FONT_FETCH_DENIED");
    if (isFetchFailure(error)) throw fetchFailure(error.code);
    if (error instanceof AppError && error.code === "FONT_FILENAME_CONFLICT")
      throw new AppError(
        error.code,
        "Two files have the same name. Choose files with different names.",
        422,
      );
    if (error instanceof AppError && error.code === "FONT_LIMIT") {
      const { unit, count, limit } = error.details ?? {};
      if (
        (unit === "files" || unit === "faces" || unit === "bytes") &&
        Number.isSafeInteger(count) &&
        Number.isSafeInteger(limit)
      )
        throw new AppError(error.code, "The font download is too large.", 422, {
          unit,
          count,
          limit,
        });
      throw fetchFailure("FONT_FETCH_SIZE");
    }
    throw fetchFailure("FONT_FETCH_UNSAFE");
  } finally {
    release?.();
  }
}

export function record(value: unknown): Record<string, unknown> {
  requireSource(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}
export function list(value: unknown, max: number): unknown[] {
  requireSource(
    Array.isArray(value) && value.length > 0 && value.length <= max,
  );
  return value;
}

// Provider JSON needn't be canonical. Count object keys before parsing so
// duplicate fields (including escaped spellings) can't silently overwrite pins.
function parseMetadata(bytes: Buffer) {
  const text = new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(
    bytes,
  );
  let depth = 0,
    keys = 0,
    tokens = 0;
  for (let i = 0; i < text.length; i++) {
    const token = text[i];
    if (token === '"') {
      while (++i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i++;
      }
      requireSource(i < text.length);
    } else if (token === "{" || token === "[") requireSource(++depth <= 32);
    else if (token === "}" || token === "]") depth--;
    else if (token === ":") keys++;
    else if (token !== ",") continue;
    requireSource(++tokens <= 1500000);
  }
  const value: unknown = JSON.parse(text, (key: string, item: unknown) => {
    if (item && typeof item === "object" && !Array.isArray(item))
      keys -= Object.keys(item).length;
    requireSource(key.length <= 512);
    return item;
  });
  requireSource(keys === 0);
  return value;
}

export function metadata(bytes: Buffer) {
  return record(parseMetadata(bytes));
}
export function metadataRows(bytes: Buffer, max: number) {
  const rows = parseMetadata(bytes);
  requireSource(Array.isArray(rows) && rows.length <= max);
  return rows.map(record);
}
