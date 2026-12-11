// CI-only authenticated transport. Keep verification tail identical to frozen bootstrap.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { open, writeFile, lstat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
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
const defaultSleep = delay;
const downloadAttempts = 3;
const maxRetryDelayMs = 30_000;
const downloadBudgetMs = 120_000;
const retryable = (status) => status === 429 || (status >= 500 && status < 600);
const httpDate =
  /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;
// RFC 9110 section 10.2.3: delta-seconds or an HTTP-date. Never logged.
const retryAfterMs = (response, now) => {
  const header = response.headers.get("retry-after") ?? "";
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const date = httpDate.test(header) ? Date.parse(header) : Number.NaN;
  return Number.isNaN(date) ? null : Math.max(0, date - now);
};
async function fetchAsset(request, signal, { sleep, started }) {
  for (let attempt = 1; ; attempt++) {
    const response = await request();
    if (response.ok && response.body) return response;
    const failure = new Error(httpFailure("Release download failed", response));
    if (!retryable(response.status) || attempt >= downloadAttempts)
      throw failure;
    const now = Date.now();
    const wait = retryAfterMs(response, now) ?? 1000 * 2 ** (attempt - 1);
    if (wait > maxRetryDelayMs || wait >= downloadBudgetMs - (now - started))
      throw failure;
    await response.body?.cancel().catch(() => {});
    try {
      await sleep(wait, { signal });
    } catch {
      // Preserve the HTTP diagnostic if the request deadline aborts the wait.
      throw failure;
    }
    if (signal?.aborted || Date.now() - started >= downloadBudgetMs)
      throw failure;
  }
}

// The frozen verification tail calls globalThis.fetch directly. The permanent
// dispatcher shares its storage across module evaluations and applies retries
// before the tail consumes the response body.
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
      if (typeof url === "string" && url.startsWith(assetPrefix)) {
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
const releaseDownloads = installDispatcher();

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
  return releaseDownloads.run({ sleep, started: Date.now() }, () =>
    verifiedDownload(requested, stage, apiToken),
  );
}

async function verifiedDownload(requested, stage, apiToken) {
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
  const github = (path) => githubRequest(path, apiToken);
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
