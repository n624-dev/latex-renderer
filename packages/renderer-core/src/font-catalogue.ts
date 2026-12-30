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
  allowsFontAcquisition,
  fontSourceSchema,
  type FontBlob,
  type FontCatalogueEntry,
  type FontSource,
  type ReviewedFontRecord,
} from "@latex-renderer/contracts/font-supply";
import {
  catalogueKey,
  fontDestination,
  indexFontSnapshot,
} from "@latex-renderer/database";
import { fontFaceAliases, fontFamilyKey } from "./document-requirements.js";

import {
  beginFontsource,
  type FontsourceOperation,
} from "./font-fontsource-operation.js";

type Source = FontSource["source"];
type Access = "hidden" | "read" | "acquire";

export { catalogueKey, validFontSnapshot } from "@latex-renderer/database";

function indexSnapshot(records: readonly ReviewedFontRecord[]) {
  const rows = indexFontSnapshot(records);
  if (!rows) return;
  const aliases = new Map<string, ReviewedFontRecord[]>();
  for (const row of rows.values()) {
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
  return function forActor(
    authorize: (pin: FontSource) => Access | undefined,
    fontsource?: FontsourceOperation,
  ) {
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
      const row = index?.rows.get(catalogueKey(parsed.data));
      if (
        !row ||
        !sameBlob(row.entry.source.artifact, parsed.data.artifact) ||
        access(row) !== "acquire"
      )
        return;
      return allowsFontAcquisition(row) ? row : undefined;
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
      const transfer = await retrieveFontArtifact(
        row,
        signal,
        () => resolve(entry.source) === row,
        fontsource,
      );
      signal.throwIfAborted();
      if (resolve(entry.source) !== row) throw unavailable();
      return { ...transfer, ...structuredClone({ entry, member, output }) };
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

type TransportRecord = Parameters<typeof fontDestination>[0];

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
  row: TransportRecord,
  signal: AbortSignal,
  authorized: () => boolean,
  api?: ReturnType<typeof beginFontsource>["api"],
) {
  const initial = api?.url ?? fontDestination(row);
  if (!initial) throw unavailable();
  const pin = row.entry.source;
  const expected = api?.expected ?? pin.artifact;
  // An opaque provider ETag can identify a client on later requests.
  const cacheable = !row.releaseAssetPath && pin.source !== "fontsource";
  const cacheKey = JSON.stringify([initial.href, pin]);
  const prior = cacheable && cached?.key === cacheKey ? cached : undefined;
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
      const { size } = expected;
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
        return verify(Buffer.from(prior.bytes), expected);
      }
      if (status !== 200) throw unavailable();
      const body = Buffer.alloc(size);
      let used = 0;
      for await (const chunk of response as AsyncIterable<Buffer>) {
        signal.throwIfAborted();
        if (
          (pin.source === "fontsource" && !authorized()) ||
          used + chunk.length > size
        )
          throw unavailable();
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
      verify(body, expected);
      const tag = headers.etag;
      if (
        cacheable &&
        tag &&
        /^"[!#-~]{1,126}"$/.test(tag) &&
        response.headersDistinct.etag?.length === 1
      )
        cached = { key: cacheKey, etag: tag, bytes: Buffer.from(body) };
      else if (pin.source !== "fontsource") cached = undefined;
      return body;
    } finally {
      response.destroy();
    }
  }
  throw unavailable();
}

// Only trusted adapters can supply a reviewed companion file. Keep the
// destination policy, cache, retry and process budgets common to all roles.
export function retrieveGoogleFontDocument(
  source: FontSource,
  path: string,
  signal: AbortSignal,
  authorized: () => boolean,
) {
  const pin = fontSourceSchema.parse(source);
  if (
    pin.source !== "google-fonts" ||
    !/^(ofl|apache|ufl)\/[a-z0-9_-]+\/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(
      path,
    )
  )
    throw unavailable();
  return retrieveFontArtifact(
    { entry: { source: pin }, path, member: null, releaseAssetPath: null },
    signal,
    authorized,
  );
}

async function retrieveFontArtifact(
  row: ReviewedFontRecord | TransportRecord,
  caller: AbortSignal,
  actor: () => boolean,
  operation?: FontsourceOperation,
) {
  caller.throwIfAborted();
  if (busy || pendingLookup) throw unavailable();
  busy = true;
  try {
    const signal = AbortSignal.any([caller, AbortSignal.timeout(30_000)]);
    const session =
      row.entry.source.source === "fontsource" && operation && "output" in row
        ? beginFontsource(row, operation)
        : undefined;
    if (row.entry.source.source === "fontsource" && !session)
      throw unavailable();
    const authorized = () =>
      !signal.aborted && actor() && (!session || session.current());

    for (let attempt = 0; ; attempt++) {
      try {
        if (session && !session.verified) {
          session.verifyResponse(
            await download(row, signal, authorized, session.api),
          );
        }
        const bytes = await download(row, signal, authorized);
        signal.throwIfAborted();
        const evidence = session
          ? await session.inspectAndBind(bytes, signal, authorized)
          : undefined;
        if (session && !authorized()) throw unavailable();
        return { bytes, ...(evidence && { fontsource: evidence }) };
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
