// CI-only authenticated transport. Keep verification tail identical to frozen bootstrap.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, writeFile, lstat, mkdtemp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  validReleaseVersion,
  isReleaseCandidate,
} from "../scripts/release-version.mjs";
import { releaseAttestationArgs } from "../scripts/release-attestation.mjs";
import { validateReleaseArchive } from "../scripts/release-archive.mjs";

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
        return fetchAsset(() => original.apply(this, args), signal, context);
      }
    }
    return original.apply(this, args);
  }
  dispatcher[dispatcherMarker] = storage;
  globalThis.fetch = dispatcher;
  return storage;
}

async function responseBytes(url, maximum, apiToken) {
  const response = await globalThis.fetch(url, {
    signal: globalThis.AbortSignal.timeout(120_000),
    redirect: "error",
    headers: {
      "User-Agent": "latex-renderer-bootstrap",
      ...(apiToken ? { Authorization: `Bearer ${apiToken}` } : {}),
    },
  });
  if (!response.ok || !response.body)
    throw new Error(httpFailure("Release request failed", response));
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maximum) throw new Error("Release metadata exceeds limit");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
const githubRequest = async (path, apiToken) =>
  JSON.parse(
    (
      await responseBytes(
        `https://api.github.com/repos/${repo}/${path}`,
        8 * 1024 ** 2,
        apiToken,
      )
    ).toString(),
  );

export async function downloadPublishedRelease(
  requested,
  stage,
  { sleep = defaultSleep, apiToken } = {},
) {
  const context = { sleep, stage, asset: undefined };
  return installDispatcher().run(context, async () => {
    try {
      return await verifiedDownload(requested, stage, apiToken, context);
    } finally {
      context.asset = undefined;
    }
  });
}

async function verifiedDownload(requested, stage, apiToken, context) {
  if (
    apiToken !== undefined &&
    // RFC 6750 section 2.1: opaque b64token, not a GitHub prefix/format.
    // Explicit whitespace rejection also excludes a final newline before `$`.
    (typeof apiToken !== "string" ||
      /\s/.test(apiToken) ||
      !/^[-A-Za-z0-9._~+/]+=*$/.test(apiToken))
  )
    throw new Error("Invalid release API credential");
  // Explicit opt-in for CI only. Never read ambient host credentials.
  const releasePath = "releases/tags/v";
  const github = async (path) => {
    const metadata = await githubRequest(path, apiToken);
    if (path.startsWith(releasePath) && Array.isArray(metadata?.assets)) {
      // The tail below checks the asset's identity, size and digest metadata
      // before fetching it. Pass its advertised size to the transport so a
      // failed transfer never hands a partial body to the artifact writer.
      const name = `latex-renderer-server-${path.slice(releasePath.length)}.tar.gz`;
      context.asset = metadata.assets.find((asset) => asset?.name === name);
    }
    return metadata;
  };
  const version = validReleaseVersion(requested.replace(/^v/, "")),
    tag = `v${version}`;
  const release = await github(`releases/tags/${tag}`);
  if (
    release?.draft !== false ||
    release.immutable !== true ||
    release.tag_name !== tag ||
    release.prerelease !== isReleaseCandidate(version)
  )
    throw new Error("Bootstrap accepts only immutable published releases");
  const name = `latex-renderer-server-${version}.tar.gz`;
  const assets = release.assets?.filter((a) => a.name === name);
  const asset = assets?.length === 1 ? assets[0] : null;
  const url = `https://github.com/${repo}/releases/download/${tag}/${name}`;
  if (
    !asset ||
    asset.browser_download_url !== url ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest ?? "") ||
    !Number.isSafeInteger(asset.size) ||
    asset.size < 1 ||
    asset.size > 1024 ** 3
  )
    throw new Error("Invalid immutable release asset");
  let object = (await github(`git/ref/tags/${tag}`)).object;
  for (let depth = 0; object?.type === "tag" && depth < 4; depth++) {
    if (!/^[a-f0-9]{40}$/.test(object.sha ?? ""))
      throw new Error("Invalid release tag object");
    object = (await github(`git/tags/${object.sha}`)).object;
  }
  if (object?.type !== "commit" || !/^[a-f0-9]{40}$/.test(object.sha ?? ""))
    throw new Error("Release tag has no commit");
  const artifact = join(stage, name),
    handle = await open(artifact, "wx", 0o600);
  const hash = createHash("sha256");
  let size = 0;
  try {
    const response = await globalThis.fetch(url, {
      signal: globalThis.AbortSignal.timeout(120_000),
    });
    if (!response.ok || !response.body)
      throw new Error("Release download failed");
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > asset.size) throw new Error("Release exceeds expected size");
      hash.update(chunk);
      let offset = 0;
      while (offset < chunk.length) {
        const written = await handle.write(
          chunk,
          offset,
          chunk.length - offset,
        );
        if (!written.bytesWritten)
          throw new Error("Release write made no progress");
        offset += written.bytesWritten;
      }
    }
  } finally {
    await handle.close();
  }
  if (size !== asset.size || `sha256:${hash.digest("hex")}` !== asset.digest)
    throw new Error("Release checksum mismatch");
  const proof = await github(
    `attestations/${encodeURIComponent(asset.digest)}`,
  );
  if (
    !Array.isArray(proof.attestations) ||
    !proof.attestations.length ||
    proof.attestations.length > 30
  )
    throw new Error("Release attestation missing");
  const bundle = join(stage, "attestation.jsonl");
  await writeFile(
    bundle,
    proof.attestations.map((a) => JSON.stringify(a.bundle)).join("\n") + "\n",
    { mode: 0o600, flag: "wx" },
  );
  const gh = "/usr/local/bin/gh",
    info = await lstat(gh);
  if (!info.isFile() || info.uid !== 0 || info.mode & 0o022)
    throw new Error("GitHub verifier must be root-owned");
  execFileSync(
    gh,
    releaseAttestationArgs({ artifact, tag, commit: object.sha, bundle }),
    {
      stdio: "inherit",
      timeout: 120_000,
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        HOME: stage,
        GH_CONFIG_DIR: stage,
        GH_PROMPT_DISABLED: "1",
      },
    },
  );
  const topLevel = `latex-renderer-server-${version}`;
  await validateReleaseArchive({
    bundle: artifact,
    topLevel,
    maxEntries: 50_000,
    maxExpandedBytes: 2 * 1024 ** 3,
    maxExpandedFileBytes: 256 * 1024 ** 2,
  });
  execFileSync(
    "/usr/bin/tar",
    ["-xzf", artifact, "--no-same-owner", "--no-same-permissions", "-C", stage],
    { timeout: 120_000 },
  );
  return { source: join(stage, topLevel), version, commit: object.sha };
}
