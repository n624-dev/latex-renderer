// CI-only asset transport. Share the package verifier after the transport boundary.
import { githubFailure, networkFailure } from "./release-failure.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { downloadPublishedRelease as downloadVerified } from "../scripts/managed-release.mjs";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { serverArchive } from "../scripts/release-build-policy.mjs";

const repo = "n624-dev/latex-renderer";
// Only bounded numeric diagnostics, never response bodies or credentials.
const httpFailure = (prefix, response) => {
  const limits = ["x-ratelimit-remaining", "x-ratelimit-reset", "retry-after"]
    .map((name) => [name, response.headers.get(name)])
    .filter(([, value]) => /^\d{1,16}$/.test(value ?? ""))
    .map(([name, value]) => `${name}=${value}`);
  return `${prefix}: HTTP ${response.status}${limits.length ? ` (${limits.join(", ")})` : ""}`;
};
const assetPrefix = `https://github.com/${repo}/releases/download/`;
const defaultSleep = (milliseconds, { signal }) =>
  delay(milliseconds, undefined, { signal });
const downloadAttempts = 3;
const maxRetryDelayMs = 30_000;
const downloadBudgetMs = 120_000;
const retryableStatus = (status) =>
  status === 429 || (status >= 500 && status < 600);
const transientCodes = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "EPIPE",
  "ERR_STREAM_PREMATURE_CLOSE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_RES_CONTENT_LENGTH_MISMATCH",
  "UND_ERR_SOCKET",
]);
class IncompleteAssetError extends Error {}

function transientTransport(error) {
  // Node fetch usually wraps the underlying socket error in a TypeError.
  for (let depth = 0; error && depth < 4; depth++, error = error.cause) {
    if (error.name === "AbortError") return false;
    if (error instanceof IncompleteAssetError || transientCodes.has(error.code))
      return true;
  }
  return false;
}

const months = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
const imfFixdate = new RegExp(
  `^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\\d{2}) (${months}) (\\d{4}) (\\d{2}):(\\d{2}):(\\d{2}) GMT$`,
);
const rfc850Date = new RegExp(
  `^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\\d{2})-(${months})-(\\d{2}) (\\d{2}):(\\d{2}):(\\d{2}) GMT$`,
);
const asctimeDate = new RegExp(
  `^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (${months}) ([ \\d]\\d) (\\d{2}):(\\d{2}):(\\d{2}) (\\d{4})$`,
);
const utc = (year, month, day, hour, minute, second) => {
  const time = Date.UTC(
    year,
    months.split("|").indexOf(month),
    day,
    hour,
    minute,
    second,
  );
  const date = new Date(time);
  // Reject calendar overflow such as 31 Feb instead of normalising it.
  return date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
    ? time
    : Number.NaN;
};
// RFC 9110 section 5.6.7: recipients accept IMF-fixdate and the obsolete
// RFC 850 and asctime formats. A two-digit RFC 850 year more than 50 years in
// the future means the most recent past year with the same last two digits.
const parseHttpDate = (header, now) => {
  let m;
  if ((m = imfFixdate.exec(header)))
    return utc(+m[3], m[2], +m[1], +m[4], +m[5], +m[6]);
  if ((m = rfc850Date.exec(header))) {
    const current = new Date(now).getUTCFullYear();
    const year = current - (current % 100) + Number(m[3]);
    const time = utc(year, m[2], +m[1], +m[4], +m[5], +m[6]);
    const limit = new Date(now);
    limit.setUTCFullYear(current + 50);
    // Compare the whole timestamp, not only the year, against now + 50 years.
    return time > limit.getTime()
      ? utc(year - 100, m[2], +m[1], +m[4], +m[5], +m[6])
      : time;
  }
  if ((m = asctimeDate.exec(header)))
    return utc(+m[6], m[1], +m[2].trim(), +m[3], +m[4], +m[5]);
  return Number.NaN;
};
// RFC 9110 section 10.2.3: delta-seconds or an HTTP-date. Never logged.
const retryAfterMs = (response, now) => {
  const header = response.headers.get("retry-after") ?? "";
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const date = parseHttpDate(header, now);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
};

async function* replayAsset(file, directory, signal) {
  try {
    yield* createReadStream(file, { signal });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function spoolAsset(response, expectedSize, stage, signal) {
  let directory;
  try {
    directory = await mkdtemp(join(stage, ".release-download-"));
    const file = join(directory, "asset");
    let size = 0;
    const limit = new Transform({
      transform(chunk, _encoding, callback) {
        size += chunk.length;
        if (size > expectedSize) {
          callback(new Error("Release exceeds expected size"));
        } else {
          callback(null, chunk);
        }
      },
    });
    await pipeline(
      Readable.fromWeb(response.body),
      limit,
      createWriteStream(file, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    if (size < expectedSize)
      throw new IncompleteAssetError("Release download incomplete");
    signal?.throwIfAborted();
    // Replay the completed file with backpressure and remove it when the
    // verifier finishes reading or stops early.
    return new globalThis.Response(
      globalThis.ReadableStream.from(replayAsset(file, directory, signal)),
      {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      },
    );
  } catch (error) {
    if (directory) await rm(directory, { recursive: true, force: true });
    if (!response.body.locked) await response.body.cancel().catch(() => {});
    throw error;
  }
}

async function fetchAsset(request, signal, { asset, sleep, stage }) {
  // The frozen tail also creates the shared abort signal at the asset request.
  const deadline = globalThis.performance.now() + downloadBudgetMs;
  for (let attempt = 1; ; attempt++) {
    let failure;
    let wait = 1000 * 2 ** (attempt - 1);
    try {
      const response = await request();
      if (response.ok && response.body)
        return await spoolAsset(response, asset.size, stage, signal);
      failure = new Error(httpFailure("Release download failed", response));
      failure.releaseFailure = githubFailure(
        response.status,
        response.headers.get("x-ratelimit-remaining"),
      );
      await response.body?.cancel().catch(() => {});
      if (!retryableStatus(response.status)) throw failure;
      wait = retryAfterMs(response, Date.now()) ?? wait;
    } catch (error) {
      if (signal?.aborted || !transientTransport(error)) throw error;
      failure = error;
    }
    if (
      attempt >= downloadAttempts ||
      signal?.aborted ||
      wait > maxRetryDelayMs ||
      wait >= deadline - globalThis.performance.now()
    )
      throw failure;
    try {
      await sleep(wait, { signal });
    } catch {
      // Preserve the last failure if the request deadline aborts the wait.
      throw failure;
    }
    if (signal?.aborted || globalThis.performance.now() >= deadline)
      throw failure;
  }
}

// The frozen verification tail calls globalThis.fetch directly. Install the
// dispatcher on the first download, wrapping the fetch then in use, and keep
// it installed for the lifetime of the process. The marker shares storage
// across module evaluations. Only the matching asset fetch in an active
// download's async context is intercepted. Other calls use the wrapped fetch.
const dispatcherMarker = Symbol.for("latex-renderer.ci-release-fetch");
function installDispatcher() {
  const original = globalThis.fetch;
  if (original[dispatcherMarker]) return original[dispatcherMarker];
  const storage = new AsyncLocalStorage();
  function dispatcher(...args) {
    const context = storage.getStore();
    if (context) {
      const [input, options] = args;
      const request = input instanceof globalThis.Request ? input : undefined;
      const url =
        request?.url ?? (input instanceof globalThis.URL ? input.href : input);
      if (
        typeof url === "string" &&
        url.startsWith(assetPrefix) &&
        url === context.asset?.browser_download_url
      ) {
        const signal = options?.signal ?? request?.signal;
        return fetchAsset(
          () => original.apply(this, args),
          signal,
          context,
        ).catch((error) => {
          const reason = networkFailure(error);
          if (reason) error.releaseFailure = reason;
          throw error;
        });
      }
    }
    return original.apply(this, args);
  }
  dispatcher[dispatcherMarker] = storage;
  globalThis.fetch = dispatcher;
  return storage;
}

async function responseBytes(path, maximum) {
  const since = Date.now();
  const response = await globalThis.fetch(
    `https://api.github.com/repos/${repo}/${path}`,
    {
      signal: globalThis.AbortSignal.timeout(120_000),
      redirect: "error",
      headers: {
        "User-Agent": "latex-renderer-bootstrap",
      },
    },
  );
  if (!response.ok || !response.body) {
    const error = new Error(httpFailure("Release request failed", response));
    error.relay = {
      since,
      until: Date.now(),
      path,
      message: `Release request failed: HTTP ${response.status}`,
    };
    throw error;
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maximum) throw new Error("Release metadata exceeds limit");
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) {
    // The relay cuts a response only when GitHub's own response breaks off.
    // A request that never reaches the local relay is a fixture failure, and
    // the relay answers 502 when it cannot reach GitHub.
    const reason = networkFailure(error);
    if (reason) error.releaseFailure = reason;
    throw error;
  }
  return Buffer.concat(chunks);
}
const githubRequest = async (path) =>
  JSON.parse((await responseBytes(path, 8 * 1024 ** 2)).toString());

export async function downloadPublishedRelease(
  requested,
  stage,
  { sleep = defaultSleep } = {},
) {
  const context = { sleep, stage, asset: undefined };
  return installDispatcher().run(context, async () => {
    try {
      return await verifiedDownload(requested, stage, context);
    } finally {
      context.asset = undefined;
    }
  });
}

async function verifiedDownload(requested, stage, context) {
  const releasePath = "releases/tags/v";
  const github = async (path) => {
    const metadata = await githubRequest(path);
    if (path.startsWith(releasePath) && Array.isArray(metadata?.assets)) {
      // The tail below checks the asset's identity, size and digest metadata
      // before fetching it. Pass its advertised size to the transport so a
      // failed transfer never hands a partial body to the artifact writer.
      const name = serverArchive(path.slice(releasePath.length));
      context.asset = metadata.assets.find((asset) => asset?.name === name);
    }
    return metadata;
  };
  return downloadVerified(requested, stage, github);
}
