import { request } from "node:https";
import { URL } from "node:url";
import { TextDecoder } from "node:util";
import { pinPublicHttps } from "../../packages/shared/src/public-https.ts";
import { retryAfterMs } from "../../packages/shared/src/retry.ts";
import { texLiveKeyUrl, texLiveLimits } from "./verify-tex-upstream.mjs";

const sources = new Map([
  [
    "cisa-kev",
    {
      url: "https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json",
      timeoutMs: 15_000,
      maxBytes: 8 * 1024 ** 2,
    },
  ],
  [
    "debian-tracker",
    {
      url: "https://security-tracker.debian.org/tracker/data/json",
      timeoutMs: 90_000,
      maxBytes: 128 * 1024 ** 2,
    },
  ],
]);

export function timestamp(value, now = Date.now()) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(
      value,
    )
  )
    return null;
  const time = Date.parse(value);
  const day = value.slice(0, 10);
  if (
    !Number.isFinite(time) ||
    time > now ||
    !new Date(day).toISOString().startsWith(day)
  )
    return null;
  return new Date(time).toISOString();
}

export function entityTag(value) {
  return typeof value === "string" && /^(?:W\/)?"[!#-~]{1,256}"$/.test(value)
    ? value
    : null;
}

export function httpDate(value) {
  if (typeof value !== "string" || value.length !== 29) return null;
  const date = new Date(value);
  return date.toUTCString() === value && date.getTime() <= Date.now()
    ? value
    : null;
}

function send(endpoint, host, signal, etag, modified, github, body, raw) {
  return new Promise((resolve, reject) => {
    request(
      {
        ...endpoint,
        signal,
        method: body ? "POST" : "GET",
        headers: {
          Host: host,
          ...(body
            ? {
                Accept: "application/json",
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(body),
              }
            : github
              ? {
                  Accept: "application/vnd.github+json",
                  "User-Agent": "latex-renderer-base-review",
                  "X-GitHub-Api-Version": "2022-11-28",
                }
              : { Accept: raw ? "*/*" : "application/json, text/plain" }),
          "Accept-Encoding": "identity",
          ...(etag
            ? { "If-None-Match": etag }
            : modified
              ? { "If-Modified-Since": modified }
              : {}),
        },
      },
      resolve,
    )
      .once("error", reject)
      .end(body);
  });
}

async function readBody(response, maxBytes, raw) {
  const { headers } = response;
  const type = headers["content-type"]?.split(";")[0].trim().toLowerCase();
  const length = headers["content-length"];
  // The approved raw repository serves JSON as text/plain.
  if (
    (!raw && !["application/json", "text/plain"].includes(type)) ||
    (raw && headers["content-range"] !== undefined) ||
    (headers["content-encoding"] ?? "identity") !== "identity" ||
    Number(length) > maxBytes
  )
    return { status: "invalid" };

  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > maxBytes) return { status: "invalid" };
    chunks.push(chunk);
  }
  if (!response.complete || (length !== undefined && Number(length) !== size))
    return { status: "invalid" };
  const bytes = Buffer.concat(chunks, size);
  if (raw) return size ? { status: "ok", data: bytes } : { status: "invalid" };
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return {
    status: "ok",
    etag: entityTag(headers.etag),
    lastModified: httpDate(headers["last-modified"]),
    data: JSON.parse(text),
  };
}

export function isCandidateId(id) {
  return typeof id === "string" && /^CVE-\d{4}-\d{4,19}$/.test(id);
}

export function collectCveDeltaJson() {
  return readTarget({
    url: "https://raw.githubusercontent.com/CVEProject/cvelistV5/main/cves/deltaLog.json",
    maxBytes: 8 * 1024 ** 2,
    timeoutMs: 15000,
  });
}

export function collectCveJson(id, previousTag, previousModified) {
  if (!isCandidateId(id)) return Promise.resolve({ status: "invalid" });
  const [, year, sequence] = id.split("-");
  const bucket = sequence.slice(0, -3) + "xxx";
  return readTarget(
    {
      url: `https://raw.githubusercontent.com/CVEProject/cvelistV5/main/cves/${year}/${bucket}/${id}.json`,
      maxBytes: 512 * 1024,
      timeoutMs: 5000,
    },
    previousTag,
    previousModified,
  );
}

export async function collectPublicJson(
  source,
  previousTag,
  previousModified = null,
) {
  const target = sources.get(source);
  if (!target) return { status: "invalid" };
  return readTarget(target, previousTag, previousModified);
}

export function readCtanAtom() {
  return readTarget({
    url: "https://ctan.org/ctan-ann/atom/",
    raw: true,
    mediaType: "application/atom+xml",
    maxBytes: 512 * 1024,
    timeoutMs: 10000,
  });
}

const archiveFiles = new Map([
  ["checksum", "texlive.tlpdb.sha512"],
  ["signature", "texlive.tlpdb.sha512.asc"],
  ["database", "texlive.tlpdb"],
]);

export function readTexFile(date, part, timeoutMs) {
  if (
    typeof date !== "string" ||
    !/^202[67]-\d\d-\d\d$/.test(date) ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 60000 ||
    (part !== "publicKey" && !archiveFiles.has(part))
  )
    return { status: "invalid" };
  const url =
    part === "publicKey"
      ? texLiveKeyUrl()
      : `https://texlive.info/tlnet-archive/${date.replaceAll("-", "/")}/tlnet/tlpkg/${archiveFiles.get(part)}`;
  return readTarget({
    url,
    raw: true,
    maxBytes: texLiveLimits[part],
    timeoutMs,
  });
}

// One request per target. Never follow Location or retry inside the scan.
async function readTarget(target, previousTag, previousModified) {
  const { timeoutMs, maxBytes } = target;
  const url = new URL(target.url);
  if (target.body && url.href !== osvEndpoint) return { status: "invalid" };
  const modified = httpDate(previousModified);
  const signal = globalThis.AbortSignal.timeout(timeoutMs);
  const etag = entityTag(previousTag);
  let response;
  try {
    const endpoint = await pinPublicHttps(
      url,
      url.origin,
      signal,
      undefined,
      undefined,
      timeoutMs,
    );
    if (!endpoint) return { status: "missing", reason: "destination" };
    response = await send(
      endpoint,
      url.host,
      signal,
      etag,
      modified,
      target.github,
      target.body,
      target.raw,
    );
    const { statusCode, headers } = response;
    const quota = target.github && headers["x-ratelimit-remaining"] === "0";
    const reset = headers["x-ratelimit-reset"];
    const delay = retryAfterMs(headers["retry-after"]);
    const retry =
      quota && /^\d{10}$/.test(reset ?? "")
        ? Math.max(delay ?? 0, Number(reset) * 1000 - Date.now() + 1000)
        : (delay ?? null);
    const page = target.github
      ? { link: headers.link, ...(quota ? { retryAfterMs: retry } : {}) }
      : {};
    if (statusCode === 304) {
      if (target.raw) return { status: "invalid" };
      if (
        etag
          ? headers.etag !== undefined && headers.etag !== etag
          : !modified ||
            (headers["last-modified"] !== undefined &&
              headers["last-modified"] !== modified)
      )
        return { status: "missing", reason: "unusable-cache" };
      return { status: "unchanged", etag, lastModified: modified, ...page };
    }
    if (
      statusCode === 429 ||
      (statusCode === 403 &&
        (headers["x-ratelimit-remaining"] === "0" ||
          headers["retry-after"] !== undefined)) ||
      (statusCode === 503 && headers["retry-after"] !== undefined)
    ) {
      return {
        status: "missing",
        reason: "rate-limit",
        retryAfterMs: retry,
      };
    }
    if (target.raw && (statusCode === 404 || statusCode === 410))
      return { status: "missing", reason: "absent" };
    if (
      target.raw &&
      statusCode >= 200 &&
      statusCode < 400 &&
      statusCode !== 200
    )
      return { status: "invalid" };
    if (statusCode !== 200) return { status: "missing", reason: "http" };
    const expectedType = target.body ? "application/json" : target.mediaType;
    if (
      expectedType &&
      headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
        expectedType
    )
      return { status: "invalid" };
    return { ...(await readBody(response, maxBytes, target.raw)), ...page };
  } catch {
    if (signal.aborted) return { status: "missing", reason: "timeout" };
    return response
      ? { status: "invalid" }
      : { status: "missing", reason: "network" };
  } finally {
    response?.destroy();
  }
}

const packages = new Map([
  ["npm", /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/],
  ["maven", /^[A-Za-z0-9][A-Za-z0-9_.-]*:[A-Za-z0-9][A-Za-z0-9_.-]*$/],
  ["pip", /^[a-z0-9]+(?:-[a-z0-9]+)*$/],
  ["go", /^[a-z0-9.-]+\.[a-z]+(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/],
]);

export function advisoryPair(pair) {
  return (
    typeof pair?.name === "string" &&
    pair.name.length <= 214 &&
    packages.get(pair.ecosystem)?.test(pair.name) === true
  );
}

export const advisoryPageSize = 50;
const cursorPattern = /^[A-Za-z0-9_+=/-]{1,512}$/;
const endpoint = "https://api.github.com/advisories";

function advisoryUrl(pair, after) {
  const url = new URL(endpoint);
  url.searchParams.set("type", "reviewed");
  url.searchParams.set("ecosystem", pair.ecosystem);
  url.searchParams.set("affects", pair.name);
  url.searchParams.set("per_page", String(advisoryPageSize));
  if (after) url.searchParams.set("after", after);
  return url;
}

// A Link is evidence of another page, never a request destination.
export function nextAdvisoryCursor(pair, link) {
  if (link === undefined) return null;
  let next = null;
  for (const part of link.split(/,\s*(?=<)/)) {
    const match = /^<([^>]+)>;\s*rel="(next|prev|first|last)"$/.exec(part);
    if (!match) return false;
    if (match[2] !== "next") continue;
    if (next !== null || !URL.canParse(match[1])) return false;
    const url = new URL(match[1]);
    next = url.searchParams.get("after");
    if (!next || !cursorPattern.test(next)) return false;
    const expected = advisoryUrl(pair, next);
    url.searchParams.sort();
    expected.searchParams.sort();
    if (url.href !== expected.href) return false;
  }
  return next;
}

export async function collectAdvisoryPage(pair, after, previous) {
  if (
    !advisoryPair(pair) ||
    (after !== null &&
      (typeof after !== "string" || !cursorPattern.test(after)))
  )
    return { status: "invalid" };
  return readTarget(
    {
      url: advisoryUrl(pair, after),
      github: true,
      timeoutMs: 7000,
      maxBytes: 2 * 1024 ** 2,
    },
    previous?.etag,
    previous?.lastModified,
  );
}

const osvEndpoint = "https://api.osv.dev/v1/query";
const osvEcosystems = new Map([
  ["npm", "npm"],
  ["maven", "Maven"],
  ["pip", "PyPI"],
  ["go", "Go"],
]);

// Only a reviewed public coordinate may cross this boundary. Never serialize
// a caller's inventory object, even when it happens to contain these fields.
export function osvQuery(input) {
  if (
    !input ||
    typeof input !== "object" ||
    !["verifiedPublic", "ecosystem", "name", "version"].every((key) =>
      Object.hasOwn(input, key),
    ) ||
    Object.keys(input).length !== 4
  )
    return null;
  const { verifiedPublic, ecosystem, name, version } = input;
  if (
    verifiedPublic !== true ||
    !advisoryPair({ ecosystem, name }) ||
    typeof version !== "string" ||
    version.length > 128 ||
    !/^(?:v)?\d[A-Za-z0-9]*(?:[.+_-][A-Za-z0-9]+)*$/.test(version)
  )
    return null;
  if (
    (ecosystem === "npm" || ecosystem === "go") &&
    !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(
      ecosystem === "go" ? version.replace(/^v/, "") : version,
    )
  )
    return null;
  const mapped = osvEcosystems.get(ecosystem);
  return mapped ? { package: { ecosystem: mapped, name }, version } : null;
}

export function osvPageToken(value) {
  return typeof value === "string" && /^[A-Za-z0-9_+=/.-]{1,512}$/.test(value);
}

export async function collectOsvPage(input, token) {
  const query = osvQuery(input);
  if (!query || (token !== null && !osvPageToken(token)))
    return { status: "invalid" };
  if (token !== null) query.page_token = token;
  const body = JSON.stringify(query);
  if (Buffer.byteLength(body) > 1024) return { status: "invalid" };
  return readTarget({
    url: osvEndpoint,
    body,
    timeoutMs: 7000,
    maxBytes: 2 * 1024 ** 2,
  });
}
