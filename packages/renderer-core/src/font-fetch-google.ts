import type { DatabaseSync } from "node:sqlite";
import { fetchFailure } from "./font-https.js";
import { createHash } from "node:crypto";
import { assertFamilyFileCount } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { fontFamilyKey } from "./document-requirements.js";
import { maxFontBytes } from "./font-structure.js";
import {
  blob,
  list,
  metadata,
  MiB,
  record,
  requireSource,
  type FetchSession,
} from "./font-fetch-transport.js";

function gitId(value: unknown) {
  requireSource(typeof value === "string" && /^[a-f0-9]{40}$/.test(value));
  return value;
}

// Git object IDs bind the provider's tree and raw responses. Storage and
// selection identities use SHA-256 independently of the wire object format.
function gitHash(kind: "tree" | "blob", bytes: Buffer) {
  return createHash("sha1")
    .update(`${kind} ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

interface Entry {
  mode: string;
  sha: string;
  size: unknown;
}
async function tree(session: FetchSession, sha: string, limit: number) {
  const data = metadata(
    await session.get(
      "github",
      "/repos/google/fonts/git/trees/" + sha,
      8 * MiB,
    ),
  );
  requireSource(data.sha === sha && data.truncated === false);
  const entries = new Map<string, Entry>();
  const parts: Buffer[] = [];
  for (const value of list(data.tree, limit)) {
    const { path, mode, sha: id, type, size } = record(value);
    requireSource(
      typeof path === "string" &&
        path.length > 0 &&
        path.length <= 512 &&
        !/[\p{Cc}\p{Cs}/]/u.test(path) &&
        !entries.has(path) &&
        typeof mode === "string" &&
        (mode === "040000"
          ? type === "tree"
          : mode === "160000"
            ? type === "commit"
            : ["100644", "100755", "120000"].includes(mode) && type === "blob"),
    );
    const hash = gitId(id);
    parts.push(
      Buffer.from(mode.replace(/^0/, "") + " " + path + "\0"),
      Buffer.from(hash, "hex"),
    );
    entries.set(path, { mode, sha: hash, size });
  }
  requireSource(gitHash("tree", Buffer.concat(parts)) === sha);
  return entries;
}

const key = (s: string) => fontFamilyKey(s).replace(/[^a-z0-9]/g, "");

function fontBlock(block: string, family: string) {
  const fields = new Map<string, string>();
  for (const line of block.split(/\r?\n/)) {
    const field =
      /^\s*(name|filename|style|weight|post_script_name)\b(.*)$/.exec(line);
    if (!field) continue;
    const [, key, value] = field;
    requireSource(key && value && !fields.has(key));
    const match = (
      key === "weight" ? /^: ([1-9]\d{0,3})$/ : /^: "([^"\\]+)"$/
    ).exec(value);
    requireSource(match?.[1]);
    fields.set(key, match[1]);
  }
  const name = fields.get("filename");
  const weight = Number(fields.get("weight"));
  const style = fields.get("style");
  const postScriptName = fields.get("post_script_name");
  requireSource(
    name && /^[A-Za-z0-9][A-Za-z0-9_.+,[\] -]{0,190}\.(ttf|otf)$/i.test(name),
  );
  requireSource(
    fields.get("name") === family &&
      weight >= 1 &&
      weight <= 1000 &&
      (style === "normal" || style === "italic") &&
      postScriptName &&
      postScriptName.length <= 512,
  );
  return { name, weight, style, postScriptName };
}

export async function googleIndex(session: FetchSession) {
  const body = await session.get("google", "/metadata/fonts", 24 * MiB);
  const prefix = /^\)\]\}',?\n/.exec(body.toString("latin1", 0, 6));
  const catalogue = metadata(body.subarray(prefix?.[0].length ?? 0));
  const familyList = list(catalogue.familyMetadataList, 10000);
  const catalogueSha256 = sha256Hex(body);
  const commit = metadata(
    await session.get("github", "/repos/google/fonts/commits/main", 8 * MiB),
  );
  const version = gitId(commit.sha);
  const rootTree = gitId(record(record(commit.commit).tree).sha);
  const root = await tree(session, rootTree, 1024);
  const folders = new Map<string, { directory: string; sha: string }[]>();
  for (const group of ["apache", "ofl", "ufl"]) {
    const parent = root.get(group);
    requireSource(parent?.mode === "040000");
    for (const [name, entry] of await tree(session, parent.sha, 10000)) {
      if (entry.mode !== "040000" || !/^[a-zA-Z0-9_-]{1,128}$/.test(name))
        continue;
      const matches = folders.get(key(name)) ?? [];
      matches.push({ directory: group + "/" + name, sha: entry.sha });
      folders.set(key(name), matches);
    }
  }
  const families = new Map<string, string>();
  const summaries = new Map<
    string,
    { variantCount?: number; license?: string }
  >();
  const familyId = (name: string) => sha256Hex(JSON.stringify([version, name]));
  for (const value of familyList) {
    const { family, fonts, license } = record(value);
    requireSource(
      typeof family === "string" &&
        family.trim() === family &&
        family.length &&
        family.length <= 256 &&
        !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(family) &&
        !summaries.has(family),
    );
    const variants =
      fonts && typeof fonts === "object" && !Array.isArray(fonts)
        ? Object.keys(fonts)
        : [];
    summaries.set(family, {
      ...(variants.length &&
        variants.every((key) => /^[1-9]\d{0,2}i?$/.test(key)) && {
          variantCount: variants.length,
        }),
      ...(typeof license === "string" &&
        /^[a-zA-Z0-9 .+-]{1,128}$/.test(license) && { license }),
    });
    families.set(familyId(family), family);
  }
  const rows = Array.from(families, ([id, name]) => ({
    id,
    name,
    fold: fontFamilyKey(name),
    slug: key(name),
  })).sort((a, b) => a.name.localeCompare(b.name, "en"));

  function search(query: string, offset = 0) {
    requireSource(
      typeof query === "string" &&
        query.length <= 200 &&
        Number.isSafeInteger(offset) &&
        offset >= 0,
    );
    const fold = fontFamilyKey(query.trim()),
      slug = key(query);
    const matches = rows.filter(
      (row) => row.fold.includes(fold) || (slug && row.slug.includes(slug)),
    );
    const entries = matches
      .slice(offset, offset + 64)
      .map(({ id, name }) => ({ id, name, ...summaries.get(name) }));
    return { version, entries, total: matches.length };
  }

  async function styles(session: FetchSession, id: string) {
    const family = families.get(id);
    if (!family) throw fetchFailure("FONT_FETCH_MISSING");
    const candidates = folders.get(key(family));
    const directory = candidates?.[0];
    if (!candidates || !directory) throw fetchFailure("FONT_FETCH_MISSING");
    requireSource(candidates.length === 1);
    const { directory: folder, sha } = directory;
    const entries = await tree(session, sha, 256);
    async function read(session: FetchSession, name: string, max: number) {
      const entry = entries.get(name);
      if (!entry) throw fetchFailure("FONT_FETCH_MISSING");
      requireSource(entry.mode === "100644" && typeof entry.size === "number");
      const path = `/google/fonts/${version}/${folder}/${encodeURIComponent(name)}`;
      const bytes = await session.get("raw", path, max, entry.size, true);
      requireSource(gitHash("blob", bytes) === entry.sha);
      return bytes;
    }
    const data = await read(session, "METADATA.pb", MiB);
    const text = new TextDecoder("utf8", { fatal: true }).decode(data);
    const names = Array.from(text.matchAll(/^name: "([^"\r\n]+)"\r?$/gm));
    requireSource(names.length === 1 && names[0]?.[1] === family);
    const metadataSha256 = sha256Hex(data);
    const files = new Map<
      string,
      ReturnType<typeof fontBlock> & { gitBlob: string }
    >();
    // Only accept top-level fonts blocks. A source or companion filename
    // cannot select a downloadable file.
    const blocks = text.match(/^fonts\s*\{[^{}]*\}/gm) ?? [];
    assertFamilyFileCount(blocks.length);
    requireSource(
      blocks.length === (text.match(/^[ \t]*fonts\b/gm) ?? []).length,
    );
    for (const block of blocks) {
      const font = fontBlock(block, family);
      const { name } = font;
      const entry = entries.get(name);
      requireSource(
        entry?.mode === "100644" &&
          typeof entry.size === "number" &&
          Number.isSafeInteger(entry.size) &&
          entry.size > 0,
      );
      const fileId = sha256Hex(JSON.stringify([id, name, entry.sha]));
      requireSource(!files.has(fileId) && files.size < 64);
      files.set(fileId, { ...font, gitBlob: entry.sha });
    }
    requireSource(files.size);
    return {
      entries: Array.from(files, ([id, { name, style, weight }]) => ({
        id,
        name,
        style,
        weight,
      })),
      async read(session: FetchSession, fileId: string) {
        const file = files.get(fileId);
        if (!file) throw fetchFailure("FONT_FETCH_MISSING");
        const { name } = file;
        const bytes = await read(session, name, maxFontBytes);
        const path = folder + "/" + name;
        return {
          bytes,
          version,
          filename: "google-" + fileId + name.slice(-4),
          identity: path,
          evidence: {
            source: "google-fonts" as const,
            family,
            path,
            commit: version,
            rootTree,
            tree: sha,
            catalogueSha256,
            metadataSha256,
            ...file,
            artifact: blob(bytes),
          },
        };
      },
    };
  }
  return { search, styles, familyId, version, rootTree };
}

const day = 86_400_000;
export type GoogleSnapshot = {
  catalogue: Awaited<ReturnType<typeof googleIndex>>;
  observed: number;
  expires: number;
};
export function liveGoogle(snapshot: GoogleSnapshot, margin = 0) {
  const now = Date.now();
  return (
    now >= snapshot.observed &&
    now + margin < snapshot.observed + day &&
    performance.now() + margin < snapshot.expires
  );
}

function digest(observed: number, bytes: Uint8Array) {
  return createHash("sha256")
    .update("google-font-index-v1:" + String(observed) + ":")
    .update(bytes)
    .digest("hex");
}

// Reparse the original six bounded responses with the same path, tree,
// duplicate-key and count checks as a live fetch. No cached URL is followed.
async function fromCache(db: DatabaseSync, session: FetchSession) {
  const row = db
    .prepare(
      "SELECT fetched_at,payload,digest FROM font_google_index WHERE slot=1",
    )
    .get();
  if (!row) return;
  const { fetched_at: observed, payload } = row;
  if (
    typeof observed !== "number" ||
    !Number.isSafeInteger(observed) ||
    observed <= 0 ||
    observed > Date.now() ||
    !(payload instanceof Uint8Array) ||
    payload.length > 64 * MiB + 24 ||
    digest(observed, payload) !== row.digest
  )
    return;
  const bytes = Buffer.from(
    payload.buffer,
    payload.byteOffset,
    payload.byteLength,
  );
  let position = 0;
  const started = performance.now();
  const age = Date.now() - observed;
  try {
    const catalogue = await googleIndex({
      ...session,
      get(_host, _path, limit) {
        session.check();
        const n = bytes.readUInt32BE(position);
        position += 4;
        requireSource(n > 0 && n <= limit && position + n <= bytes.length);
        position += n;
        return Promise.resolve(bytes.subarray(position - n, position));
      },
    });
    requireSource(position === bytes.length);
    return { catalogue, observed, expires: started + day - age };
  } catch {
    session.check();
    return;
  }
}

export async function refreshGoogleIndex(
  session: FetchSession,
  db: DatabaseSync | undefined,
  previous: GoogleSnapshot | undefined,
) {
  const stored = db ? await fromCache(db, session) : undefined;
  const last =
    stored && (!previous || stored.observed > previous.observed)
      ? stored
      : previous;
  if (last && liveGoogle(last, 3_600_000)) return last;
  const parts: Buffer[] = [];
  const catalogue = await googleIndex({
    ...session,
    async get(...args: Parameters<FetchSession["get"]>) {
      const bytes = await session.get(...args);
      const size = Buffer.alloc(4);
      size.writeUInt32BE(bytes.length);
      parts.push(size, bytes);
      return bytes;
    },
  });
  session.check();
  for (const prior of [previous, stored])
    if (prior?.catalogue.version === catalogue.version)
      requireSource(prior.catalogue.rootTree === catalogue.rootTree);
  const observed = Date.now();
  if (db) {
    const payload = Buffer.concat(parts);
    session.check();
    db.prepare(
      "INSERT INTO font_google_index(slot,fetched_at,digest,payload) VALUES(1,?,?,?) ON CONFLICT(slot) DO UPDATE SET fetched_at=excluded.fetched_at,digest=excluded.digest,payload=excluded.payload",
    ).run(observed, digest(observed, payload), payload);
  }
  return { catalogue, observed, expires: performance.now() + day };
}
