import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  appendFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  statfs,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { currentPeriodTags, periodTagExpiry } from "./ghcr-period-tags.mjs";
import { isMainModule } from "./is-main-module.mjs";

export const baseRepository = "ghcr.io/n624-dev/latex-renderer-texlive";
const pinRepository = "n624-dev/latex-renderer";
const imageTypes = [
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
];
const indexTypes = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
];
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const hash = (bytes) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
export const advisoryKeepTagPattern = /^advisory-keep-[a-f0-9]{64}$/;
export const releasedAdvisoryIndex = JSON.stringify({
  schemaVersion: 2,
  mediaType: indexTypes[0],
  manifests: [],
  annotations: {
    "org.opencontainers.image.description": "Released renderer advisory holds",
  },
});
export const releasedAdvisoryDigest = hash(releasedAdvisoryIndex);
const architectures = ["amd64", "arm64"];

// TeX Live 2026 stays in the archive until the next release appears in spring
// 2027. The snapshot resolver checks the release itself.
const dateTagPattern = /^202[67]-\d{2}-\d{2}$/;

function dateTag(value) {
  if (
    !dateTagPattern.test(value ?? "") ||
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  )
    throw new Error("A supported canonical date is required");
  return value;
}

export const baseInputsLabel = "jp.n624.latex-renderer.base-inputs-sha256";
const maxRevision = 99;

// YYYY-MM-DD names the first Base of a TeX Live snapshot. YYYY-MM-DD-rN (N >= 2)
// names a later Base of the same snapshot with other build inputs.
export function parseBaseTag(value) {
  const match = /^(202[67]-\d{2}-\d{2})(?:-r([2-9]|[1-9]\d))?$/.exec(
    value ?? "",
  );
  if (!match)
    throw new Error("A supported canonical date or revision is required");
  return { date: dateTag(match[1]), revision: Number(match[2] ?? 1) };
}

export function isBaseRevisionTag(value) {
  try {
    return parseBaseTag(value).revision > 1;
  } catch {
    return false;
  }
}

function descriptor(value) {
  if (
    !value ||
    !imageTypes.includes(value.mediaType) ||
    !digestPattern.test(value.digest ?? "") ||
    !Number.isSafeInteger(value.size) ||
    value.size < 1 ||
    value.size > 2 * 1024 ** 2
  )
    throw new Error("Invalid Base manifest descriptor");
  return { mediaType: value.mediaType, digest: value.digest, size: value.size };
}

export function basePlatforms(manifest) {
  if (
    manifest?.schemaVersion !== 2 ||
    !indexTypes.includes(manifest.mediaType) ||
    !Array.isArray(manifest.manifests) ||
    manifest.manifests.length !== 2
  )
    throw new Error("Base index must contain exactly amd64 and arm64");
  const selected = {};
  for (const item of manifest.manifests) {
    const arch = item?.platform?.architecture;
    if (
      !architectures.includes(arch) ||
      item.platform.os !== "linux" ||
      (item.platform.variant &&
        !(arch === "arm64" && item.platform.variant === "v8")) ||
      selected[arch]
    )
      throw new Error("Unexpected or duplicate Base platform");
    selected[arch] = {
      ...descriptor(item),
      platform: { os: "linux", architecture: arch },
    };
  }
  if (selected.amd64.digest === selected.arm64.digest)
    throw new Error("Base platforms must have distinct manifests");
  return selected;
}

export async function baseDigestIdentities(digest, registry) {
  const root = await registry.manifest(digest);
  if (root?.digest !== digest)
    throw new Error("Cannot verify advisory Base digest");
  if (imageTypes.includes(root.manifest.mediaType)) {
    const configDigest = root.manifest.config?.digest;
    if (!digestPattern.test(configDigest ?? ""))
      throw new Error("Cannot verify advisory Base manifest");
    return [configDigest];
  }
  const descriptors = Object.values(basePlatforms(root.manifest));
  const identities = await Promise.all(
    descriptors.map(async (descriptor) => {
      const child = await registry.manifest(descriptor.digest);
      const configDigest = child?.manifest.config?.digest;
      if (
        child?.digest !== descriptor.digest ||
        child.size !== descriptor.size ||
        child.manifest.mediaType !== descriptor.mediaType ||
        !digestPattern.test(configDigest ?? "")
      )
        throw new Error("Cannot verify advisory Base platform manifest");
      return [descriptor.digest, configDigest];
    }),
  );
  return [...new Set(identities.flat())].sort();
}

export async function nativeBaseIdentities(
  digest,
  arch,
  registry,
  { local = false } = {},
) {
  if (!architectures.includes(arch))
    throw new Error("Unsupported native Base architecture");
  const root = await registry.manifest(digest);
  if (root?.digest !== digest || root.manifest.schemaVersion !== 2)
    throw new Error("Cannot verify advisory Base digest");
  const index = indexTypes.includes(root.manifest.mediaType);
  let selected;
  if (index && local) {
    const candidates = root.manifest.manifests.filter(
      ({ platform }) =>
        platform?.os === "linux" &&
        platform.architecture === arch &&
        (!platform.variant || (arch === "arm64" && platform.variant === "v8")),
    );
    if (candidates.length !== 1)
      throw new Error("Cannot verify local Base platform");
    selected = descriptor(candidates[0]);
  } else if (index) {
    selected = basePlatforms(root.manifest)[arch];
  }
  const native = selected ? await registry.manifest(selected.digest) : root;
  const config = native?.manifest.config?.digest;
  if (
    !native ||
    native.manifest.schemaVersion !== 2 ||
    !imageTypes.includes(native.manifest.mediaType) ||
    !digestPattern.test(config ?? "") ||
    (selected &&
      (native.digest !== selected.digest ||
        native.size !== selected.size ||
        native.manifest.mediaType !== selected.mediaType))
  )
    throw new Error("Cannot verify advisory Base platform manifest");
  return {
    ...(index ? { index: digest } : {}),
    manifest: native.digest,
    config,
  };
}

// Metadata only, with bounded bodies/timeouts. Only an actual manifest 404
// means absent; auth, rate limiting and network failures must stop publication.
export function registryClient({
  fetchImpl = globalThis.fetch,
  repository = baseRepository,
  actor,
  token,
} = {}) {
  const imagePath = repository.slice("ghcr.io/".length);
  let bearer;
  async function authorization() {
    if (bearer) return bearer;
    if (Boolean(actor) !== Boolean(token))
      throw new Error("Partial registry credentials");
    const response = await fetchImpl(
      `https://ghcr.io/token?service=ghcr.io&scope=${encodeURIComponent(`repository:${imagePath}:${token ? "pull,push" : "pull"}`)}`,
      {
        headers: token
          ? {
              Authorization: `Basic ${Buffer.from(`${actor}:${token}`).toString("base64")}`,
            }
          : {},
        signal: globalThis.AbortSignal.timeout(30_000),
        redirect: "error",
      },
    );
    if (!response.ok)
      throw new Error(`Registry authorization failed: HTTP ${response.status}`);
    const data = JSON.parse(await boundedBody(response));
    if (
      typeof data.token !== "string" ||
      !data.token ||
      data.token.length > 16_384
    )
      throw new Error("Invalid registry authorization");
    bearer = data.token;
    return bearer;
  }
  async function request(path, { timeout = 30_000, ...options } = {}) {
    return fetchImpl(`https://ghcr.io/v2/${imagePath}/${path}`, {
      ...options,
      headers: {
        ...options.headers,
        Authorization: `Bearer ${await authorization()}`,
      },
      signal: globalThis.AbortSignal.timeout(timeout),
      redirect: options.redirect ?? "error",
    });
  }
  async function blob(digest, timeout = 30_000) {
    const response = await request(`blobs/${digest}`, {
      redirect: "manual",
      timeout,
    });
    if (![302, 307].includes(response.status)) return response;
    const location = new globalThis.URL(response.headers.get("location") ?? "");
    if (
      location.protocol !== "https:" ||
      location.hostname !== "pkg-containers.githubusercontent.com" ||
      location.port ||
      location.username ||
      location.password ||
      location.hash
    )
      throw new Error("Unexpected registry blob redirect");
    // The CDN URL is signed. Never forward the registry Bearer credential
    // (or write Basic credential) to a different origin.
    return fetchImpl(location, {
      signal: globalThis.AbortSignal.timeout(timeout),
      redirect: "error",
    });
  }
  return {
    async manifest(reference) {
      if (
        !digestPattern.test(reference) &&
        !dateTagPattern.test(reference) &&
        !isBaseRevisionTag(reference) &&
        !advisoryKeepTagPattern.test(reference) &&
        !periodTagExpiry(reference) &&
        reference !== "latest"
      )
        throw new Error("Unsafe registry reference");
      const response = await request(`manifests/${reference}`, {
        headers: { Accept: [...imageTypes, ...indexTypes].join(", ") },
      });
      if (response.status === 404) return null;
      if (!response.ok)
        throw new Error(`Registry manifest failed: HTTP ${response.status}`);
      const bytes = await boundedBody(response),
        digest = hash(bytes);
      if (
        response.headers.get("docker-content-digest") !== digest ||
        (digestPattern.test(reference) && reference !== digest)
      )
        throw new Error("Registry manifest digest mismatch");
      const manifest = JSON.parse(bytes);
      if (
        manifest.schemaVersion !== 2 ||
        ![...imageTypes, ...indexTypes].includes(manifest.mediaType)
      )
        throw new Error("Unsupported registry manifest");
      return { manifest, digest, bytes, size: Buffer.byteLength(bytes) };
    },
    async config(digest) {
      if (!digestPattern.test(digest)) throw new Error("Invalid config digest");
      const response = await blob(digest);
      if (!response.ok)
        throw new Error(`Registry config failed: HTTP ${response.status}`);
      const bytes = await boundedBody(response);
      if (hash(bytes) !== digest)
        throw new Error("Registry config digest mismatch");
      return JSON.parse(bytes);
    },
    // Layer bytes for the caller to bound and verify against the descriptor.
    async layer(digest) {
      if (!digestPattern.test(digest)) throw new Error("Invalid layer digest");
      const response = await blob(digest, 600_000);
      if (!response.ok || !response.body)
        throw new Error(`Registry layer failed: HTTP ${response.status}`);
      return response.body;
    },
    async tags() {
      const names = [];
      for (let last; ;) {
        const response = await request(
          `tags/list?n=1000${last ? `&last=${encodeURIComponent(last)}` : ""}`,
        );
        if (!response.ok)
          throw new Error(`Registry tag list failed: HTTP ${response.status}`);
        const page = JSON.parse(await boundedBody(response)).tags;
        if (!Array.isArray(page) || page.some((tag) => typeof tag !== "string"))
          throw new Error("Invalid registry tag list");
        names.push(...page);
        if (!response.headers.get("link")) return names;
        if (!page.length || page.at(-1) === last || names.length > 20_000)
          throw new Error("Registry tag list did not advance");
        last = page.at(-1);
      }
    },
    async put(tag, bytes) {
      if (!token) throw new Error("Registry writes require credentials");
      const keep = advisoryKeepTagPattern.test(tag);
      if (!keep && tag !== "latest" && !periodTagExpiry(tag)) parseBaseTag(tag);
      const index = JSON.parse(bytes);
      const digest = hash(bytes);
      if (!keep || digest !== releasedAdvisoryDigest) {
        basePlatforms(index);
        if (keep && tag !== `advisory-keep-${digest.slice(7)}`)
          throw new Error("Advisory keep tag must identify its fixed Base");
      }
      const response = await request(`manifests/${tag}`, {
        method: "PUT",
        body: bytes,
        headers: { "Content-Type": index.mediaType },
      });
      if (
        response.status !== 201 ||
        response.headers.get("docker-content-digest") !== digest
      )
        throw new Error(
          `Registry index write not confirmed: HTTP ${response.status}`,
        );
    },
  };
}

const maxMetadataBytes = 2 * 1024 ** 2;

async function boundedBody(response) {
  if (Number(response.headers.get("content-length")) > maxMetadataBytes)
    throw new Error("Oversized registry metadata");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > maxMetadataBytes) throw new Error("Oversized registry metadata");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Creating a Git ref is atomic and cannot replace an existing ref. The
// annotated tag object stores a digest independently of GHCR tag visibility.
function periodPinTagName(tag) {
  if (!periodTagExpiry(tag)) throw new Error("Invalid fixed period tag");
  return `ghcr-period/${tag}`;
}

function revisionPinTagName(tag) {
  if (!isBaseRevisionTag(tag)) throw new Error("Invalid Base revision tag");
  return `ghcr-revision/${tag}`;
}

const dailyPinTagName = (tag) => `ghcr-daily/${dateTag(tag)}`;

export function periodPinStore(options) {
  const { read, claim } = digestPinStore(periodPinTagName, options);
  return { read, claim };
}

// A revision number keeps its digest after GHCR retention removes the tag, so
// a later run never assigns the same number to another Base.
export function revisionPinStore(options) {
  return digestPinStore(revisionPinTagName, options);
}

// Daily has no suffix. Keep revisionPinStore strict for existing callers.
function publicationPinStore(options) {
  return {
    ...revisionPinStore(options),
    daily: digestPinStore(dailyPinTagName, options),
  };
}

function digestPinStore(name, { token, commit, fetchImpl = globalThis.fetch }) {
  const tags = publicationTags({ token, commit, fetchImpl });
  function assign(tag, digest, createOnly) {
    if (!digestPattern.test(digest))
      throw new Error("Invalid period pin identity");
    return tags.claim(name(tag), digest, createOnly);
  }
  return {
    async read(tag) {
      const digest = await tags.read(name(tag));
      if (digest !== null && !digestPattern.test(digest))
        throw new Error(`Invalid period pin object for ${tag}`);
      return digest;
    },
    claim: (tag, digest) => assign(tag, digest, false),
    claimNew: (tag, digest) => assign(tag, digest, true),
  };
}

export class InvalidPublicationPin extends Error {}

// One instance per scan. Start the shared deadline lazily, after Trivy.
export function publicationPinReaders({
  token,
  fetchImpl = globalThis.fetch,
  now = () => globalThis.performance.now(),
  signal,
} = {}) {
  let deadline;
  let stopped = false;
  const unavailable = new Error("Publication pin unavailable");
  const invalid = () => new InvalidPublicationPin("Invalid publication pin");

  async function read(name, tag) {
    let tagName;
    try {
      if (typeof tag !== "string") throw invalid();
      tagName = name(tag);
    } catch {
      throw invalid();
    }
    const start = now();
    deadline ??= start + 30_000;
    const end = Math.min(deadline, start + 5_000);
    if (stopped || signal?.aborted || !(end > start)) {
      stopped = true;
      throw unavailable;
    }
    const controller = new globalThis.AbortController();
    const abort = () => {
      stopped = true;
      controller.abort();
    };
    const timer = globalThis.setTimeout(abort, Math.ceil(end - start));
    signal?.addEventListener("abort", abort, { once: true });
    let body;
    const interrupted = new Promise((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(unavailable), {
        once: true,
      });
    });
    function checkTime() {
      if (!(now() < end)) abort();
      if (controller.signal.aborted) throw unavailable;
    }
    async function get(url, init) {
      checkTime();
      if (stopped || init.method !== "GET") throw unavailable;
      let response;
      try {
        response = await fetchImpl(url, init);
      } catch {
        throw unavailable;
      }
      const { status, headers } = response;
      if (
        status === 429 ||
        status === 403 ||
        headers.has("retry-after") ||
        headers.get("x-ratelimit-remaining") === "0"
      )
        stopped = true;
      if (status !== 200 || controller.signal.aborted || !(now() < end))
        response.body?.cancel().catch(() => {});
      checkTime();
      if (status !== 200 && status !== 404) throw unavailable;
      return response;
    }
    async function pinJson(response) {
      checkTime();
      const limit = 64 * 1024;
      body = response.body?.getReader();
      if (!body || Number(response.headers.get("content-length")) > limit)
        throw invalid();
      const bytes = Buffer.alloc(limit);
      let size = 0;
      for (;;) {
        const { done, value } = await body.read().catch(() => {
          throw unavailable;
        });
        checkTime();
        if (done) break;
        if (value.byteLength > limit - size) throw invalid();
        bytes.set(value, size);
        size += value.byteLength;
      }
      body.releaseLock();
      body = undefined;
      return JSON.parse(
        new globalThis.TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(0, size),
        ),
      );
    }
    try {
      const tags = publicationTags({
        token,
        fetchImpl: get,
        pinJson,
        signal: controller.signal,
      });
      const digest = await Promise.race([tags.read(tagName), interrupted]);
      checkTime();
      if (digest !== null && !digestPattern.test(digest)) throw invalid();
      return digest;
    } catch (error) {
      if (controller.signal.aborted || error === unavailable) throw unavailable;
      throw invalid();
    } finally {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      body?.cancel().catch(() => {});
    }
  }
  const reader = (name) => ({ read: (tag) => read(name, tag) });
  return {
    daily: reader(dailyPinTagName),
    revision: reader(revisionPinTagName),
    period: reader(periodPinTagName),
  };
}

// A re-run keeps the commit of its first attempt. Only the current main may
// decide that a published date needs a Base with other inputs.
export async function requireCurrentMain({
  token,
  commit,
  fetchImpl = globalThis.fetch,
}) {
  const head = await publicationTags({ token, commit, fetchImpl }).mainHead();
  if (head !== commit)
    throw new Error(
      `A new Base revision requires the current main (${head}), but this run uses ${commit}. Start a new run on main`,
    );
}

function publicationTags({ token, commit, fetchImpl, pinJson, signal }) {
  const gitSha = /^[a-f0-9]{40}$/;
  function request(path, body) {
    return fetchImpl(
      `https://api.github.com/repos/${pinRepository}/git/${path}`,
      {
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
        headers: {
          Accept: "application/vnd.github+json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        redirect: "error",
        signal: signal ?? globalThis.AbortSignal.timeout(30_000),
      },
    );
  }
  async function mainHead() {
    const response = await request("ref/heads/main");
    if (!response.ok)
      throw new Error(`Main branch lookup failed: HTTP ${response.status}`);
    const ref = JSON.parse(await boundedBody(response));
    if (
      ref?.ref !== "refs/heads/main" ||
      ref.object?.type !== "commit" ||
      !gitSha.test(ref.object.sha ?? "")
    )
      throw new Error("Invalid main branch reference");
    return ref.object.sha;
  }
  async function read(tagName) {
    const response = await request(`ref/tags/${tagName}`);
    if (response.status === 404) return null;
    if (!response.ok)
      throw new Error(`Period pin lookup failed: HTTP ${response.status}`);
    const ref = pinJson
      ? await pinJson(response)
      : JSON.parse(await boundedBody(response));
    if (
      ref?.ref !== `refs/tags/${tagName}` ||
      ref.object?.type !== "tag" ||
      (pinJson && typeof ref.object.sha !== "string") ||
      !gitSha.test(ref.object.sha ?? "")
    )
      throw new Error(`Invalid period pin reference for ${tagName}`);
    const record = await request(`tags/${ref.object.sha}`);
    if (!record.ok)
      throw new Error(`Period pin object lookup failed: HTTP ${record.status}`);
    const annotation = pinJson
      ? await pinJson(record)
      : JSON.parse(await boundedBody(record));
    const message = annotation?.message;
    if (
      annotation?.sha !== ref.object.sha ||
      annotation.tag !== tagName ||
      annotation.object?.type !== "commit" ||
      (pinJson &&
        (typeof annotation.object.sha !== "string" ||
          !gitSha.test(annotation.object.sha))) ||
      typeof message !== "string"
    )
      throw new Error(`Invalid period pin object for ${tagName}`);
    return message.trim();
  }
  async function claim(tagName, message, createOnly = false) {
    if (!gitSha.test(commit ?? "") || !token)
      throw new Error("Invalid period pin identity");
    const response = await request("tags", {
      tag: tagName,
      object: commit,
      type: "commit",
      message,
    });
    if (response.status !== 201)
      throw new Error(
        `Period pin object creation failed: HTTP ${response.status}`,
      );
    const { sha } = JSON.parse(await boundedBody(response));
    if (!gitSha.test(sha ?? ""))
      throw new Error("Invalid created period pin object");
    const refName = `refs/tags/${tagName}`;
    const created = await request("refs", { ref: refName, sha });
    if (created.status === 201) {
      const ref = JSON.parse(await boundedBody(created));
      if (
        ref?.ref !== refName ||
        ref.object?.type !== "tag" ||
        ref.object.sha !== sha
      )
        throw new Error(`Period pin creation not confirmed for ${tagName}`);
      return message;
    }
    // A stale missing-ref read or lost creation reply can lead to a conflict.
    // Proceed only if the existing choice can now be read.
    if (!createOnly && [409, 422].includes(created.status)) {
      const existing = await read(tagName);
      if (existing) return existing;
    }
    throw new Error(
      `Period pin creation failed for ${tagName}: HTTP ${created.status}`,
    );
  }
  return { mainHead, read, claim };
}

// Archive the original OCI bytes. The reviewed index digest authenticates the
// index, and its descriptors authenticate each platform's manifest bytes.
export function baseBindingArchive({
  token,
  commit,
  fetchImpl = globalThis.fetch,
  readHistorical,
} = {}) {
  const tags = publicationTags({ token, commit, fetchImpl });
  function name(digest) {
    if (!digestPattern.test(digest))
      throw new Error("Invalid archived Base digest");
    return `ghcr-base-bindings/${digest.slice(7)}`;
  }
  async function verify(digest, contents) {
    const bytes = JSON.parse(contents);
    if (
      !Array.isArray(bytes) ||
      ![1, 3].includes(bytes.length) ||
      bytes.some((item) => typeof item !== "string") ||
      hash(bytes[0]) !== digest
    )
      throw new Error("Invalid archived Base manifest");
    const root = JSON.parse(bytes[0]);
    if (
      root.schemaVersion !== 2 ||
      !(bytes.length === 1 ? imageTypes : indexTypes).includes(root.mediaType)
    )
      throw new Error("Invalid archived Base manifest type");
    const manifests = new Map(
      bytes.map((item) => {
        const digest = hash(item);
        return [
          digest,
          {
            digest,
            bytes: item,
            size: Buffer.byteLength(item),
            manifest: JSON.parse(item),
          },
        ];
      }),
    );
    const identities = await baseDigestIdentities(digest, {
      manifest: (reference) => manifests.get(reference),
    });
    return { identities, manifests };
  }
  async function lookup(digest) {
    return (await tags.read(name(digest))) ?? (await readHistorical?.(digest));
  }
  return {
    async read(digest) {
      const contents = await lookup(digest);
      return contents == null
        ? null
        : (await verify(digest, contents)).identities;
    },
    // The caller supplies an independent parent pin. Recovery of its bytes
    // grants no authority to recreate a missing registry tag.
    async readIndex(digest) {
      if (typeof digest !== "string")
        throw new Error("Invalid archived Base digest");
      const contents = await lookup(digest);
      if (contents == null) return null;
      if (
        typeof contents !== "string" ||
        Buffer.byteLength(contents) > maxMetadataBytes
      )
        throw new Error("Invalid archived Base metadata");
      const { identities, manifests } = await verify(digest, contents);
      const parent = manifests.get(digest);
      const descriptors = basePlatforms(parent.manifest);
      // The two native manifests and their architecture-specific configs
      // must yield four distinct identities in the verified binding.
      if (!parent.bytes.isWellFormed() || identities.length !== 4)
        throw new Error("Invalid archived Base index identities");
      const platforms = {};
      for (const architecture of architectures) {
        const manifestDigest = descriptors[architecture].digest;
        const { bytes, manifest } = manifests.get(manifestDigest);
        const configDigest = manifest.config.digest;
        if (
          !bytes.isWellFormed() ||
          manifest.schemaVersion !== 2 ||
          typeof configDigest !== "string"
        )
          throw new Error("Invalid archived Base child manifest");
        platforms[architecture] = { bytes, manifestDigest, configDigest };
      }
      return { bytes: parent.bytes, platforms };
    },
    async save(manifestBytes, registry) {
      const digest = hash(manifestBytes);
      const tag = name(digest);
      const existing = await tags.read(tag);
      let contents = existing;
      if (contents === null) {
        const root = JSON.parse(manifestBytes);
        const platforms = imageTypes.includes(root.mediaType)
          ? []
          : Object.values(basePlatforms(root));
        const children = await Promise.all(
          platforms.map((item) => registry.manifest(item.digest)),
        );
        contents = JSON.stringify([
          manifestBytes,
          ...children.map((child) => child?.bytes),
        ]);
        await verify(digest, contents);
        contents = await tags.claim(tag, contents);
      }
      await verify(digest, contents);
      // Backfill these even if the parent was archived by an older publisher.
      for (const child of JSON.parse(contents).slice(1)) {
        const id = hash(child);
        const entry =
          (await tags.read(name(id))) ??
          (await tags.claim(name(id), JSON.stringify([child])));
        await verify(id, entry);
      }
    },
  };
}

async function publishedInputs(found, registry) {
  const inputs = new Set(
    await Promise.all(
      Object.values(basePlatforms(found.manifest)).map(async (platform) => {
        const child = await registry.manifest(platform.digest);
        if (child?.digest !== platform.digest || child.size !== platform.size)
          throw new Error("Published native Base is missing");
        const config = await registry.config(child.manifest.config?.digest);
        return config.config?.Labels?.[baseInputsLabel];
      }),
    ),
  );
  return inputs.size === 1 ? [...inputs][0] : null;
}

// Reuse the newest Base of this snapshot while its build inputs match. Other
// inputs get the next free revision, and no published tag is rewritten.
// authorizeRevision can refuse a new revision. Reuse does not need it.
export async function planBase(
  date,
  registry = registryClient(),
  { inputs, pins, authorizeRevision, requireLabeledInputs = false } = {},
) {
  dateTag(date);
  if (inputs === undefined)
    return { ...(await planTag(date, registry)), tag: date };
  if (!/^[a-f0-9]{64}$/.test(inputs))
    throw new Error("Invalid Base build inputs");
  let newest = await registry.manifest(date);
  let tag = date;
  const recorded = await pins?.daily?.read(date);
  if (recorded && newest && newest.digest !== recorded)
    throw new Error(`${date} does not match its recorded Daily pin`);
  let used = Boolean(newest || recorded);
  let next;
  for (let revision = 2; next === undefined; revision += 1) {
    if (revision > maxRevision)
      throw new Error(`No Base revision is left for ${date}`);
    const candidate = `${date}-r${revision}`;
    const found = await registry.manifest(candidate);
    const pinned = await pins.read(candidate);
    if (found && found.digest !== pinned)
      throw new Error(`${candidate} does not match its recorded revision pin`);
    if (found) [newest, tag] = [found, candidate];
    if (found || pinned) used = true;
    else next = candidate;
  }
  if (newest) {
    const published = indexTypes.includes(newest.manifest.mediaType)
      ? await publishedInputs(newest, registry)
      : undefined;
    // A Base from before input labels keeps its former date-only identity.
    if (
      (!requireLabeledInputs && published === undefined) ||
      published === inputs
    )
      return { ...(await planTag(tag, registry)), tag, inputs: published };
  }
  if (used) await authorizeRevision?.();
  return {
    mode: "create",
    digest: "",
    architectures,
    manifests: {},
    tag: used ? next : date,
    inputs,
  };
}

async function planTag(tag, registry) {
  const found = await registry.manifest(tag);
  if (!found)
    return { mode: "create", digest: "", architectures, manifests: {} };
  if (indexTypes.includes(found.manifest.mediaType))
    return {
      mode: "reuse",
      digest: found.digest,
      architectures,
      manifests: basePlatforms(found.manifest),
    };
  const config = await registry.config(found.manifest.config?.digest);
  if (config.os !== "linux" || config.architecture !== "amd64")
    throw new Error("Unexpected legacy Base architecture");
  return {
    mode: "legacy",
    digest: found.digest,
    architectures: ["amd64"],
    manifests: {
      amd64: {
        ...descriptor({
          ...found.manifest,
          digest: found.digest,
          size: found.size,
        }),
        platform: { os: "linux", architecture: "amd64" },
      },
    },
  };
}

export async function nativeBaseDigest(
  arch,
  registry = registryClient(),
  reference = "latest",
) {
  if (!architectures.includes(arch))
    throw new Error("Unsupported native Base architecture");
  const published = await registry.manifest(reference);
  if (!published) throw new Error("No published Base is available");
  let component = published;
  if (indexTypes.includes(published.manifest.mediaType)) {
    const selected = basePlatforms(published.manifest)[arch];
    component = await registry.manifest(selected.digest);
    if (!component || component.size !== selected.size)
      throw new Error("Published native Base is missing");
  } else if (arch !== "amd64")
    throw new Error(
      "Publish and anonymously verify a new dual-native Base before ARM host acceptance",
    );
  const config = await registry.config(component.manifest.config?.digest);
  const labels = config.config?.Labels;
  const canonical = labels?.["jp.n624.latex-renderer.texlive.repository"];
  const installer = labels?.["jp.n624.latex-renderer.texlive.installer-sha512"];
  const date =
    /^https:\/\/texlive\.info\/tlnet-archive\/(202[67])\/(\d{2})\/(\d{2})\/tlnet$/.exec(
      canonical ?? "",
    );
  if (!date || !/^[a-f0-9]{128}$/.test(installer ?? ""))
    throw new Error("Published Base provenance is invalid");
  dateTag(date.slice(1).join("-"));
  verifyBaseConfig(config, arch, { canonical, installer });
  return published.digest;
}

function identity(expected) {
  dateTag(expected.date);
  if (
    expected.tag !== undefined &&
    parseBaseTag(expected.tag).date !== expected.date
  )
    throw new Error("Base tag does not match its snapshot");
  if (expected.inputs !== undefined && !/^[a-f0-9]{64}$/.test(expected.inputs))
    throw new Error("Invalid Base build inputs");
  if (
    !/^[a-f0-9]{128}$/.test(expected.installer ?? "") ||
    !/^[a-f0-9]{40}$/.test(expected.commit ?? "") ||
    !/^\d+$/.test(expected.runId ?? "") ||
    !/^[1-9]\d*$/.test(expected.attempt ?? "")
  )
    throw new Error("Invalid publication identity");
  const canonical = `https://texlive.info/tlnet-archive/${expected.date.replaceAll("-", "/")}/tlnet`;
  if (expected.canonical !== canonical)
    throw new Error("Noncanonical Base repository");
  return {
    date: expected.date,
    installer: expected.installer,
    canonical,
    commit: expected.commit,
    runId: expected.runId,
    attempt: expected.attempt,
    ...(expected.tag === undefined ? {} : { tag: expected.tag }),
    ...(expected.inputs === undefined ? {} : { inputs: expected.inputs }),
  };
}

export function verifyBaseConfig(config, arch, expected) {
  const labels = config?.config?.Labels;
  if (
    !architectures.includes(arch) ||
    config?.os !== "linux" ||
    config.architecture !== arch ||
    labels?.["org.opencontainers.image.title"] !== "latex-renderer-texlive" ||
    labels["jp.n624.latex-renderer.texlive.profile-kind"] !==
      "language-neutral-maximal" ||
    labels["jp.n624.latex-renderer.base-kind"] !== "texlive-only-v1" ||
    labels["jp.n624.latex-renderer.texlive.repository"] !==
      expected.canonical ||
    labels["jp.n624.latex-renderer.texlive.installer-sha512"] !==
      expected.installer ||
    (expected.inputs !== undefined &&
      labels[baseInputsLabel] !== expected.inputs) ||
    labels["jp.n624.latex-renderer.runtime-kind"] ||
    labels["jp.n624.latex-renderer.languages"]
  )
    throw new Error("Base platform/provenance mismatch or Runtime selected");
}

export function publicationIndex(records, expected) {
  const pin = identity(expected);
  if (!Array.isArray(records) || records.length !== 2)
    throw new Error("Both native validation receipts are required");
  const selected = {};
  for (const record of records) {
    const manifest = validateReceipt(record, pin);
    if (selected[record.architecture])
      throw new Error("Stale, duplicate or mismatched validation receipt");
    selected[record.architecture] = {
      ...manifest,
      platform: { os: "linux", architecture: record.architecture },
    };
  }
  const result = {
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.index.v1+json",
    manifests: architectures.map((arch) => selected[arch]),
  };
  basePlatforms(result);
  return JSON.stringify(result);
}

export {
  validateReceipt as validateBaseReceipt,
  identity as publicationIdentity,
};

function validateReceipt(record, pin) {
  if (
    record?.schema !== 1 ||
    record.validated !== true ||
    !architectures.includes(record.architecture) ||
    !digestPattern.test(record.imageId ?? "") ||
    Object.entries(pin).some(([key, value]) => record[key] !== value)
  )
    throw new Error("Stale, duplicate or mismatched validation receipt");
  return descriptor(record.manifest);
}

export const texInventoryPrefix = "jp.n624.latex-renderer.tex-inventory.v1.";

// Only the publisher constructs the index. CI can supply two annotation
// strings, never replacement descriptors or other index fields.
async function withTexAnnotations(bytes, children, collect) {
  try {
    const values = await collect(bytes, children);
    const annotations = {};
    for (const architecture of architectures) {
      const key = texInventoryPrefix + architecture;
      const value = values?.[key];
      if (typeof value === "string" && value) annotations[key] = value;
    }
    if (Object.keys(annotations).length)
      return JSON.stringify({ ...JSON.parse(bytes), annotations });
  } catch {
    // Only optional collection may fall back to the plain candidate.
  }
  return bytes;
}

export async function publishBase(
  records,
  expected,
  registry = registryClient(),
  archive,
  pins,
  { trustedTexAnnotations, trustedReceiptDirectory } = {},
) {
  let bytes = publicationIndex(records, expected);
  // A legacy caller must never silently downgrade to an ordinary claim.
  if (trustedReceiptDirectory !== undefined)
    throw new Error("Use the CI TeX inventory assembly helper");
  const assemble = trustedTexAnnotations !== undefined;
  const receipts = new Map();
  if (assemble) {
    if (typeof trustedTexAnnotations !== "function")
      throw new Error("A trusted TeX annotation collector is required");
    // Snapshot the validated bind output before any asynchronous registry work.
    for (const record of records) {
      try {
        const raw = JSON.stringify(record) + "\n";
        if (Buffer.byteLength(raw) <= maxReceiptBytes)
          receipts.set(record.architecture, Buffer.from(raw));
      } catch {
        // An unrepresentable optional proof cannot be included.
      }
    }
  }
  const tag = expected.tag ?? expected.date;
  const revision = isBaseRevisionTag(tag);
  if (revision && !pins)
    throw new Error("A Base revision requires its pin store");
  // All jobs use the same workflow concurrency group. A changed date tag is
  // never repaired/overwritten; require a fresh run and revalidation instead.
  const before = await registry.manifest(tag);
  if (before) {
    const platforms = basePlatforms(before.manifest);
    for (const record of records)
      if (
        JSON.stringify(platforms[record.architecture]) !==
        JSON.stringify({
          ...descriptor(record.manifest),
          platform: { os: "linux", architecture: record.architecture },
        })
      )
        throw new Error("Immutable date changed since validation");
    if (revision && (await pins.read(tag)) !== before.digest)
      throw new Error(`${tag} does not match its recorded revision pin`);
    if (
      !revision &&
      pins?.daily &&
      ((await pins.daily.read(tag)) ??
        (await pins.daily.claim(tag, before.digest))) !== before.digest
    )
      throw new Error(`${tag} does not match its recorded Daily pin`);
    await archive?.save(before.bytes, registry);
    return before.digest;
  }
  const children = {};
  for (const record of records) {
    const remote = await registry.manifest(record.manifest.digest);
    if (
      !remote ||
      remote.digest !== record.manifest.digest ||
      remote.size !== record.manifest.size ||
      remote.manifest.mediaType !== record.manifest.mediaType ||
      remote.manifest.config?.digest !== record.imageId
    )
      throw new Error("Uploaded Base does not match validation receipt");
    verifyBaseConfig(
      await registry.config(record.imageId),
      record.architecture,
      expected,
    );
    if (assemble)
      children[record.architecture] = {
        bytes: remote.bytes,
        manifestDigest: remote.digest,
        configDigest: remote.manifest.config.digest,
        receipt: receipts.get(record.architecture),
      };
  }
  if (await registry.manifest(tag))
    throw new Error(
      "Immutable date appeared during publication; retry validation",
    );
  const assignments = revision ? pins : pins?.daily;
  if (assemble) {
    if (typeof archive?.save !== "function")
      throw new Error("New index assembly requires an archive with save");
    if (typeof assignments?.claimNew !== "function")
      throw new Error("New index assembly requires a create-only pin store");
    if ((await assignments.read(tag)) !== null)
      throw new Error(`A new unclaimed assignment is required for ${tag}`);
    bytes = await withTexAnnotations(bytes, children, trustedTexAnnotations);
  }
  const digest = hash(bytes);
  if (assemble) await archive.save(bytes, registry);
  else await archive?.save(bytes, registry);
  if (assemble && (await registry.manifest(tag)))
    throw new Error(
      "Immutable date appeared during assembly; retry validation",
    );
  if (assignments) {
    // Even a matching conflict cannot authorize a retry of an annotated index.
    const claimed = assemble
      ? await assignments.claimNew(tag, digest)
      : await assignments.claim(tag, digest);
    if (claimed !== digest)
      throw new Error(`${tag} is already recorded for another Base`);
  }
  if (assemble && (await registry.manifest(tag)))
    throw new Error("Immutable date appeared during claim; retry validation");
  await registry.put(tag, bytes);
  await confirmTag(tag, digest, registry, sleep);
  return digest;
}

const execute = (program, args, options = {}) =>
  execFileSync(program, args, {
    stdio: "inherit",
    timeout: 1_200_000,
    ...options,
  });

async function transferManifest(layout, imageId) {
  const metadata = join(layout, "manifest.json");
  const info = await lstat(metadata);
  if (!info.isFile() || info.size > 2 * 1024 ** 2)
    throw new Error("Unbounded Base transfer manifest");
  const bytes = await readFile(metadata);
  const content = JSON.parse(bytes);
  if (
    content.schemaVersion !== 2 ||
    content.mediaType !==
      "application/vnd.docker.distribution.manifest.v2+json" ||
    content.config?.digest !== imageId
  )
    throw new Error("Transfer changed validated Base");
  return descriptor({ ...content, digest: hash(bytes), size: bytes.length });
}

export async function stageBase(
  base,
  arch,
  expected,
  existingDigest,
  registry,
  {
    run = execute,
    temporaryRoot = process.env.RUNNER_TEMP,
    transferDirectory,
    space = statfs,
  } = {},
) {
  const pin = identity(expected);
  const local = JSON.parse(
    run("docker", ["image", "inspect", base, "--format", "{{json .}}"], {
      encoding: "utf8",
      stdio: "pipe",
    }),
  );
  verifyBaseConfig(
    { os: local.Os, architecture: local.Architecture, config: local.Config },
    arch,
    pin,
  );
  if (!digestPattern.test(local.Id))
    throw new Error("Invalid validated Base image ID");
  let manifest;
  if (existingDigest) {
    const remote = await registry.manifest(existingDigest);
    if (!remote || remote.manifest.config?.digest !== local.Id)
      throw new Error("Reused Base identity changed");
    manifest = descriptor({
      ...remote.manifest,
      digest: remote.digest,
      size: remote.size,
    });
  } else {
    const temporary = await mkdtemp(join(temporaryRoot, "base-transfer-"));
    try {
      const free = await space(temporary);
      if (
        !Number.isSafeInteger(local.Size) ||
        local.Size < 1 ||
        free.bavail * free.bsize < local.Size * 2 + 2 * 1024 ** 3
      )
        throw new Error("Insufficient peak disk space for Base transfer");
      const layout = join(temporary, "layout");
      run(
        "skopeo",
        [
          "copy",
          "--retry-times",
          "2",
          "--format",
          "v2s2",
          "--dest-compress",
          "--dest-compress-format",
          "gzip",
          "--dest-compress-level",
          "1",
          `docker-daemon:${local.Id}`,
          `dir:${layout}`,
        ],
        { env: { ...process.env, TMPDIR: temporary } },
      );
      manifest = await transferManifest(layout, local.Id);
      if (transferDirectory) await rename(layout, transferDirectory);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  return {
    schema: 1,
    validated: true,
    ...pin,
    architecture: arch,
    imageId: local.Id,
    manifest,
  };
}

export async function uploadBase(
  layout,
  record,
  arch,
  expected,
  registry,
  run = execute,
) {
  const checked = validateReceipt(record, identity(expected));
  if (record.architecture !== arch)
    throw new Error("Base transfer architecture does not match receipt");
  const manifest = await transferManifest(layout, record.imageId);
  if (
    manifest.digest !== checked.digest ||
    manifest.mediaType !== checked.mediaType ||
    manifest.size !== checked.size
  )
    throw new Error("Base transfer manifest does not match receipt");
  run(
    "skopeo",
    [
      "copy",
      "--retry-times",
      "3",
      "--preserve-digests",
      `dir:${layout}`,
      `docker://${baseRepository}@${manifest.digest}`,
    ],
    { env: { ...process.env, TMPDIR: process.env.RUNNER_TEMP } },
  );
  const remote = await registry.manifest(manifest.digest);
  if (
    !remote ||
    remote.digest !== manifest.digest ||
    remote.manifest.config?.digest !== record.imageId
  )
    throw new Error("Digest-only Base upload not confirmed");
}

export const maxReceiptBytes = 16_384;

export async function readReceipt(directory, arch) {
  if (!architectures.includes(arch))
    throw new Error("Unsupported native Base architecture");
  const path = join(directory, `${arch}.json`);
  const info = await lstat(path);
  if (!info.isFile() || info.size > maxReceiptBytes || info.nlink !== 1)
    throw new Error("Invalid validation receipt file");
  return JSON.parse(await readFile(path, "utf8"));
}

async function confirmTag(tag, digest, registry, pause, previous) {
  // GHCR can acknowledge the write before a tag lookup returns the new index.
  // Retry reads only. Transport and integrity failures still fail the job.
  let observed;
  for (const delay of [0, 1000, 2000, 4000, 8000, 15000]) {
    if (delay > 0) await pause(delay);
    observed = (await registry.manifest(tag))?.digest;
    if (observed === digest) return;
    if (observed && observed !== previous)
      throw new Error(
        `${tag} promotion digest not confirmed: expected ${digest}, found ${observed}`,
      );
  }
  throw new Error(
    `${tag} promotion digest not confirmed after 6 reads: expected ${digest}, found ${observed ?? "absent"}`,
  );
}

function requirePeriodPin(tag, digest, recorded) {
  if (!recorded)
    throw new Error(
      `${tag} already exists without a period pin. Review its original publication and create the annotated Git tag at refs/tags/${periodPinTagName(tag)} before continuing`,
    );
  if (recorded !== digest)
    throw new Error(`${tag} does not match its recorded period pin`);
}

export async function verifyPeriodTag(tag, registry, pins, inventoryDigest) {
  const existing = await registry.manifest(tag);
  if (!existing || existing.digest !== inventoryDigest)
    throw new Error(`${tag} does not match its publication inventory`);
  requirePeriodPin(tag, existing.digest, await pins.read(tag));
}

export async function promoteBase(
  digest,
  published,
  registry,
  pins,
  pause = sleep,
  now = () => new Date(),
) {
  if (!digestPattern.test(digest ?? ""))
    throw new Error("A verified index digest is required");
  parseBaseTag(published);
  const index = await registry.manifest(digest);
  if (
    index?.digest !== digest ||
    (await registry.manifest(published))?.digest !== digest
  )
    throw new Error("Dated Base identity changed before promotion");
  basePlatforms(index.manifest);

  // Record choices before making any registry writes in this promotion.
  const writes = [];
  for (const tag of currentPeriodTags(now())) {
    const recorded = await pins.read(tag);
    const existing = await registry.manifest(tag);
    if (existing) {
      requirePeriodPin(tag, existing.digest, recorded);
      continue;
    }
    const chosen = recorded ?? (await pins.claim(tag, digest));
    const source = chosen === digest ? index : await registry.manifest(chosen);
    if (source?.digest !== chosen)
      throw new Error(`Recorded Base digest unavailable for ${tag}`);
    basePlatforms(source.manifest);
    writes.push({ tag, source });
  }

  const previous = await registry.manifest("latest");
  await registry.put("latest", index.bytes);
  await confirmTag("latest", digest, registry, pause, previous?.digest);
  for (const { tag, source } of writes) {
    await registry.put(tag, source.bytes);
    await confirmTag(tag, source.digest, registry, pause);
  }
}

function publicationEnvironment(env) {
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.RUNNER_ENVIRONMENT !== "github-hosted"
  )
    throw new Error("Publication entry requires a disposable hosted runner");
  return {
    date: env.SNAPSHOT_DATE,
    installer: env.TEXLIVE_INSTALLER_SHA512,
    canonical: env.TEXLIVE_REPOSITORY,
    commit: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID,
    attempt: env.BASE_VALIDATION_ATTEMPT,
    tag: env.BASE_TAG || undefined,
    inputs: env.BASE_INPUTS || undefined,
  };
}

export async function publishReceipts(directory, env, services, assembly) {
  const expected = publicationEnvironment(env);
  const records = await Promise.all(
    architectures.map((arch) => readReceipt(directory, arch)),
  );
  const { registry, archive, pins } = services ?? {
    registry: registryClient({ actor: env.GHCR_ACTOR, token: env.GHCR_TOKEN }),
    archive: baseBindingArchive({
      token: env.GHCR_TOKEN,
      commit: expected.commit,
    }),
    pins: publicationPinStore({
      token: env.GHCR_TOKEN,
      commit: expected.commit,
    }),
  };
  const digest = await publishBase(
    records,
    expected,
    registry,
    archive,
    pins,
    assembly,
  );
  await appendFile(env.GITHUB_OUTPUT, `digest=${digest}\n`);
}

async function main() {
  const [verb, argument, directory, transferDirectory] = process.argv.slice(2);
  if (verb === "publish") return publishReceipts(argument, process.env);
  const expected = publicationEnvironment(process.env);
  if (verb === "plan") {
    const validationAttempt = process.env.GITHUB_RUN_ATTEMPT;
    if (!/^[1-9]\d*$/.test(validationAttempt ?? ""))
      throw new Error("Invalid source validation attempt");
    const plan = await planBase(argument, registryClient(), {
      inputs: expected.inputs,
      pins: publicationPinStore({ token: process.env.GITHUB_TOKEN }),
      requireLabeledInputs: Boolean(process.env.VERIFY_CVES),
      // A run that does not publish may also test other inputs from a branch.
      authorizeRevision:
        process.env.PUBLISH_REQUESTED === "false"
          ? undefined
          : () =>
              requireCurrentMain({
                token: process.env.GITHUB_TOKEN,
                commit: expected.commit,
              }),
    });
    for (const [key, value] of Object.entries({
      mode: plan.mode,
      tag: plan.tag,
      inputs: plan.inputs ?? "",
      digest: plan.digest,
      architectures: JSON.stringify(plan.architectures),
      validation_attempt: validationAttempt,
      amd64_digest: plan.manifests.amd64?.digest ?? "",
      arm64_digest: plan.manifests.arm64?.digest ?? "",
    }))
      await appendFile(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  } else if (verb === "stage") {
    const receipt = await stageBase(
      argument,
      process.env.CI_ARCHITECTURE,
      expected,
      process.env.EXISTING_MANIFEST_DIGEST,
      registryClient(),
      { transferDirectory },
    );
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, `${receipt.architecture}.json`),
      JSON.stringify(receipt) + "\n",
      { flag: "wx" },
    );
  } else if (verb === "upload") {
    const arch = process.env.CI_ARCHITECTURE;
    await uploadBase(
      argument,
      await readReceipt(directory, arch),
      arch,
      expected,
      registryClient(),
    );
  } else if (verb === "promote") {
    await promoteBase(
      argument,
      expected.tag ?? expected.date,
      registryClient({
        actor: process.env.GHCR_ACTOR,
        token: process.env.GHCR_TOKEN,
      }),
      periodPinStore({
        token: process.env.GHCR_TOKEN,
        commit: expected.commit,
      }),
    );
  } else
    throw new Error(
      "usage: ghcr-base-publication.mjs plan DATE | stage BASE RECEIPTS [LAYOUT] | upload LAYOUT RECEIPTS | publish RECEIPTS | promote DIGEST",
    );
}

export function publicationFailed(error) {
  console.error(error.message);
  process.exitCode = 1;
}

if (isMainModule(import.meta.url)) main().catch(publicationFailed);
