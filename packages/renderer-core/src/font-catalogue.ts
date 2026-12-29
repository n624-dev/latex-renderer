import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { retryAfterMs, sleep } from "@latex-renderer/shared/retry";
import { sha256Hex } from "@latex-renderer/shared";
import {
  matchesPinnedHttpsPeer,
  pinPublicHttps,
} from "@latex-renderer/shared/public-https";
import {
  fontSourceSchema,
  reviewedFontRecordSchema,
  type FontBlob,
  type FontCatalogueEntry,
  type FontSource,
  type ReviewedFontRecord,
} from "@latex-renderer/contracts/font-supply";
import {
  SourcePathIndex,
  sourcePathIssue,
} from "@latex-renderer/shared/source-path";
import { fontFaceAliases, fontFamilyKey } from "./document-requirements.js";

type Source = FontSource["source"];
type Access = "hidden" | "read" | "acquire";

function key(pin: FontSource) {
  return JSON.stringify([pin.source, pin.itemId, pin.version]);
}

function checkRecord(
  row: ReviewedFontRecord,
  sizes: Map<string, number>,
  members: Map<string, SourcePathIndex>,
) {
  const { entry, output, member, chargedBytes } = row;
  const { source, original, license } = entry;
  const { artifact } = source;
  if (license?.basis !== "review") return false;
  const extension = entry.filename
    .slice(entry.filename.lastIndexOf("."))
    .toLowerCase();
  const unpack = extension === ".woff" || extension === ".woff2";
  if (
    unpack === (output.sha256 === original.sha256) ||
    chargedBytes < output.size + (unpack ? original.size : 0) ||
    new Set(entry.engines).size !== entry.engines.length
  )
    return false;
  for (const blob of [
    artifact,
    original,
    output,
    license.licenseText,
    license.evidence,
    ...license.documents.map((d) => d.blob),
  ]) {
    if (sizes.has(blob.sha256) && sizes.get(blob.sha256) !== blob.size)
      return false;
    sizes.set(blob.sha256, blob.size);
  }
  if (member === null)
    return (
      artifact.sha256 === original.sha256 &&
      row.path.toLowerCase().endsWith(extension)
    );
  if (
    artifact.sha256 === original.sha256 ||
    sourcePathIssue(member) ||
    /[\\:%\p{Cc}\p{Cf}]/u.test(member) ||
    !member.toLowerCase().endsWith(extension)
  )
    return false;
  const index = members.get(artifact.sha256) ?? new SourcePathIndex();
  members.set(artifact.sha256, index);
  return index.add(member) === undefined;
}

function indexSnapshot(records: readonly ReviewedFontRecord[]) {
  if (records.length > 4096) return;
  const rows = new Map<string, ReviewedFontRecord>();
  const destinations = new Map<string, string>();
  const aliases = new Map<string, ReviewedFontRecord[]>();
  const sizes = new Map<string, number>();
  const members = new Map<string, SourcePathIndex>();
  let bytes = 0;
  for (const input of records) {
    const parsed = reviewedFontRecordSchema.safeParse(input);
    if (!parsed.success) return;
    const row = parsed.data;
    bytes += Buffer.byteLength(JSON.stringify(row));
    const id = key(row.entry.source);
    if (
      bytes > 8 * 1024 ** 2 ||
      rows.has(id) ||
      !checkRecord(row, sizes, members)
    )
      return;
    const destination = fontDestination(row);
    if (!destination) return;
    const hash = row.entry.source.artifact.sha256;
    if (
      destinations.has(destination.href) &&
      destinations.get(destination.href) !== hash
    )
      return;
    destinations.set(destination.href, hash);
    rows.set(id, row);
    const names = new Set<string>();
    for (const face of row.entry.faces)
      for (const name of fontFaceAliases(row.entry.filename, face))
        names.add(name);
    for (const name of names) {
      const list = aliases.get(name) ?? [];
      list.push(row);
      aliases.set(name, list);
    }
  }
  return { rows, aliases };
}

type Matches = { entries: FontCatalogueEntry[]; complete: boolean };
const incomplete = (): Matches => ({ entries: [], complete: false });

// Construct only from an independently reviewed local snapshot. A partial
// refresh cannot establish absence, uniqueness or an acquisition capability.
export function localFontCatalogue(snapshot: {
  records: readonly ReviewedFontRecord[];
  complete: boolean;
  enabledSources?: readonly Source[];
}) {
  const index = Object.is(snapshot.complete, true)
    ? indexSnapshot(snapshot.records)
    : undefined;
  const enabled = new Set(
    (snapshot.enabledSources ?? []).filter(
      (source) => fontSourceSchema.shape.source.safeParse(source).success,
    ),
  );
  // Bind this view to the current authenticated actor and operation. The
  // authorizer sees pins only, never names, external paths or hidden metadata.
  return function forActor(authorize: (pin: FontSource) => Access | undefined) {
    function access(row: ReviewedFontRecord) {
      try {
        return authorize(structuredClone(row.entry.source));
      } catch {
        return undefined;
      }
    }
    function matches(name: string): Matches {
      if (!index || !enabled.size || !name || name.length > 200)
        return incomplete();
      const alias = fontFamilyKey(name);
      const entries: FontCatalogueEntry[] = [];
      for (const row of index.aliases.get(alias) ?? []) {
        const { entry } = row;
        if (!enabled.has(entry.source.source)) continue;
        const decision = access(row);
        if (decision === "hidden") continue;
        if (
          (decision !== "read" && decision !== "acquire") ||
          entries.length === 64
        )
          return incomplete();
        entries.push(structuredClone(entry));
      }
      return { entries, complete: true };
    }
    function resolve(pin: FontSource) {
      const parsed = fontSourceSchema.safeParse(pin);
      if (!parsed.success || !enabled.has(parsed.data.source)) return;
      const row = index?.rows.get(key(parsed.data));
      if (
        !row ||
        !sameBlob(row.entry.source.artifact, parsed.data.artifact) ||
        access(row) !== "acquire"
      )
        return;
      const rights = row.entry.license?.rights;
      if (
        rights?.server !== "allow" ||
        rights.backup !== "allow" ||
        rights.restore !== "allow" ||
        ((row.member !== null || /\.woff2?$/i.test(row.entry.filename)) &&
          rights.unpack !== "allow")
      )
        return;
      return row;
    }
    function reviewed(pin: FontSource) {
      const row = resolve(pin);
      if (!row) return;
      const { entry, output, chargedBytes, member } = row;
      return structuredClone({
        entry,
        output,
        chargedBytes,
        archive: member !== null,
      });
    }
    async function acquire(pin: FontSource, signal: AbortSignal) {
      const row = resolve(pin);
      if (!row) throw unavailable();
      const { entry, member, output } = row;
      const bytes = await retrieveFontArtifact(
        row,
        signal,
        () => resolve(entry.source) === row,
      );
      signal.throwIfAborted();
      if (resolve(entry.source) !== row) throw unavailable();
      return { bytes, ...structuredClone({ entry, member, output }) };
    }
    // Keep the exact reviewed destination and member in the confirmation
    // digest without exposing either path to the preparation interface.
    function repairBinding(pin: FontSource) {
      const row = resolve(pin);
      if (row)
        return {
          review: sha256Hex(JSON.stringify(row)),
          member: sha256Hex(JSON.stringify(row.member)),
        };
    }
    return { matches, reviewed, acquire, repairBinding };
  };
}

function sameBlob(a: FontBlob, b: FontBlob) {
  return a.sha256 === b.sha256 && a.size === b.size;
}

// Paths are relative to fixed roots. Adapters must establish publisher,
// version and subset trust before a record can enter the snapshot.
function fontDestination({
  entry,
  path,
  member,
  releaseAssetPath,
}: ReviewedFontRecord) {
  const { source, version } = entry.source;
  if (
    sourcePathIssue(path) ||
    /^(latest|head|main|master|stable|current)$/i.test(version) ||
    !/^[A-Za-z0-9_+@.~/-]+$/.test(path) ||
    (source !== "github-releases" && releaseAssetPath !== null)
  )
    return;
  switch (source) {
    case "google-fonts":
      if (member === null && /^(ofl|apache|ufl)\//.test(path))
        return new URL(
          `https://raw.githubusercontent.com/google/fonts/${version}/${path}`,
        );
      break;
    case "debian-main":
      if (member !== null && path.endsWith(".deb"))
        return new URL(`https://deb.debian.org/debian/pool/main/${path}`);
      break;
    case "github-releases": {
      const parts = path.split("/");
      if (
        parts.length !== 6 ||
        parts[2] !== "releases" ||
        parts[3] !== "download" ||
        parts[4] !== version ||
        (member !== null && !path.endsWith(".zip")) ||
        !releaseAssetPath ||
        !/^github-production-release-asset\/[0-9]+\/[a-f0-9-]+$/.test(
          releaseAssetPath,
        )
      )
        return;
      return new URL("https://github.com/" + path);
    }
    case "fontsource":
      if (
        member === null &&
        /^\d+\.\d+\.\d+$/.test(version) &&
        /^@fontsource(-variable)?\/[a-z0-9-]+@[0-9.]+\/files\/[a-z0-9.-]+\.woff2?$/.test(
          path,
        ) &&
        path.includes("@" + version + "/")
      )
        return new URL("https://cdn.jsdelivr.net/npm/" + path);
  }
}

const unavailable = () => new Error("Font source unavailable");
class TemporaryFailure extends Error {}
const assetOrigin = "https://release-assets.githubusercontent.com";

// Process-wide, including retries and redirects. Keep an abandoned DNS
// lookup charged until the OS resolver returns.
let busy = false;
let pendingLookup = false;
const starts: number[] = [];
const pauseUntil = new Map<string, number>();
let cached: { key: string; etag: string; bytes: Buffer } | undefined;

async function open(
  url: URL,
  signal: AbortSignal,
  etag: string | undefined,
  authorized: () => boolean,
) {
  signal.throwIfAborted();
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
    };
    void pending.then(clear, clear);
  });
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
      req.once("error", () => {
        response?.destroy();
        reject(unavailable());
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
            req.destroy(unavailable());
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

function verify(bytes: Buffer, expected: FontBlob) {
  if (bytes.length !== expected.size || sha256Hex(bytes) !== expected.sha256)
    throw unavailable();
  return bytes;
}

async function download(
  row: ReviewedFontRecord,
  signal: AbortSignal,
  authorized: () => boolean,
) {
  const initial = fontDestination(row);
  if (!initial) throw unavailable();
  const pin = row.entry.source;
  const cacheKey = JSON.stringify([initial.href, pin]);
  const prior =
    !row.releaseAssetPath && cached?.key === cacheKey ? cached : undefined;
  let url = initial;
  for (let hop = 0; hop <= 1; hop++) {
    const { response, finished } = await open(
      url,
      signal,
      prior?.etag,
      authorized,
    );
    try {
      const { statusCode: status, headers } = response;
      if (status === 302 || status === 307) {
        const location = headers.location;
        if (
          hop ||
          !row.releaseAssetPath ||
          !location ||
          location.length > 4096 ||
          response.headersDistinct.location?.length !== 1 ||
          !location.startsWith(
            assetOrigin + "/" + row.releaseAssetPath + "?",
          ) ||
          /[^!-~]|[#\\]/.test(location)
        )
          throw unavailable();
        url = new URL(location);
        if (
          url.origin !== assetOrigin ||
          url.pathname !== "/" + row.releaseAssetPath
        )
          throw unavailable();
        continue;
      }
      if (
        status === 429 ||
        ([502, 503, 504].includes(status ?? 0) &&
          headers["retry-after"] !== undefined)
      ) {
        const wait = retryAfterMs(headers["retry-after"]) ?? 60_000;
        pauseUntil.set(url.origin, performance.now() + Math.max(1000, wait));
        throw unavailable();
      }
      if (status === 502 || status === 503 || status === 504)
        throw new TemporaryFailure();
      const { size } = pin.artifact;
      if (
        headers["content-range"] !== undefined ||
        (headers["transfer-encoding"] !== undefined &&
          headers["transfer-encoding"] !== "chunked") ||
        ![undefined, "identity"].includes(headers["content-encoding"]) ||
        (headers["content-length"] !== undefined &&
          headers["content-length"] !== String(size))
      )
        throw unavailable();
      if (
        status === 304 &&
        prior &&
        headers.etag === prior.etag &&
        response.headersDistinct.etag?.length === 1
      ) {
        for await (const chunk of response as AsyncIterable<Buffer>) {
          if (chunk.length) throw unavailable();
        }
        if (!(await finished) || !response.complete) throw unavailable();
        return verify(Buffer.from(prior.bytes), pin.artifact);
      }
      if (status !== 200) throw unavailable();
      const body = Buffer.alloc(size);
      let used = 0;
      for await (const chunk of response as AsyncIterable<Buffer>) {
        signal.throwIfAborted();
        if (used + chunk.length > size) throw unavailable();
        used += chunk.copy(body, used);
      }
      if (
        used !== size ||
        !(await finished) ||
        !response.complete ||
        !authorized() ||
        signal.aborted
      )
        throw unavailable();
      verify(body, pin.artifact);
      const tag = headers.etag;
      if (
        !row.releaseAssetPath &&
        tag &&
        /^"[!#-~]{1,126}"$/.test(tag) &&
        response.headersDistinct.etag?.length === 1
      )
        cached = { key: cacheKey, etag: tag, bytes: Buffer.from(body) };
      else cached = undefined;
      return body;
    } finally {
      response.destroy();
    }
  }
  throw unavailable();
}

async function retrieveFontArtifact(
  row: ReviewedFontRecord,
  caller: AbortSignal,
  authorized: () => boolean,
) {
  caller.throwIfAborted();
  if (busy || pendingLookup) throw unavailable();
  busy = true;
  try {
    const signal = AbortSignal.any([caller, AbortSignal.timeout(30_000)]);
    for (let attempt = 0; ; attempt++) {
      try {
        const bytes = await download(row, signal, authorized);
        signal.throwIfAborted();
        return bytes;
      } catch (error) {
        if (attempt || !(error instanceof TemporaryFailure))
          throw unavailable();
        await sleep(1000, signal);
      }
    }
  } catch {
    caller.throwIfAborted();
    throw unavailable();
  } finally {
    busy = false;
  }
}
