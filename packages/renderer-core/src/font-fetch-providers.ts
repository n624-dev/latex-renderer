import {
  fontsourceMetadataSchema,
  fontsourceResponseSchema,
  releaseMetadataSchema,
  type FontBlob,
} from "@latex-renderer/contracts/font-supply";
import type { DatabaseSync } from "node:sqlite";
import {
  assertFamilyFileCount,
  checkFontsourcePin,
  requireFontsourceContinuity,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { fontFamilyKey } from "./document-requirements.js";
import { fetchFailure } from "./font-https.js";
import {
  debianFontNames,
  findDebianFont,
  maxBufferedIndex,
  type DebianIndex,
} from "./font-debian-index.js";
import {
  debianVerifier,
  type DebianTrust,
  type ReleaseFiles,
} from "./font-debian-verifier.js";
import { maxFontBytes } from "./font-structure.js";
import {
  list,
  metadata,
  metadataRows,
  MiB,
  record,
  requireSource,
  type FetchSession,
} from "./font-fetch-transport.js";

export type FontIdentifier =
  | { source: "debian-main"; packageName: string }
  | {
      source: "github-releases";
      repository: string;
      repositoryId: number;
      releaseId: number;
      assetId: number;
    }
  | {
      source: "fontsource";
      id: string;
      version: string;
      subset: string;
      weight: number | "wght";
      style: "normal" | "italic";
      format: "woff" | "woff2";
    };

function positive(value: unknown): asserts value is number {
  requireSource(
    typeof value === "number" && Number.isSafeInteger(value) && value > 0,
  );
}

async function download(
  session: FetchSession,
  host: "github" | "fontsource" | "debian",
  path: string,
  pin: FontBlob,
  repositoryId?: number,
) {
  const bytes = await session.get(
    host,
    path,
    maxFontBytes,
    pin.size,
    host === "debian"
      ? "debian"
      : repositoryId === undefined
        ? true
        : { repositoryId },
  );
  requireSource(sha256Hex(bytes) === pin.sha256);
  return bytes;
}

function releaseAsset(
  release: Record<string, unknown>,
  base: string,
  releaseId: number,
  assetId: number,
) {
  const schema = releaseMetadataSchema.shape;
  const version = schema.tag.parse(release.tag_name);
  requireSource(
    release.id === releaseId &&
      release.draft === false &&
      release.prerelease === false &&
      release.immutable === true &&
      release.url ===
        "https://api.github.com" + base + "/releases/" + String(releaseId),
  );
  const assets = list(release.assets, 256).map(record);
  const matches = assets.filter((asset) => asset.id === assetId);
  const asset = matches[0];
  if (!asset) throw fetchFailure("FONT_FETCH_MISSING");
  const path = base + "/releases/assets/" + String(assetId);
  requireSource(
    matches.length === 1 &&
      asset.state === "uploaded" &&
      asset.url === "https://api.github.com" + path &&
      assets.filter((a) => a.name === asset.name).length === 1,
  );
  const fields = schema.assets.element.shape;
  const name = fields.name.parse(asset.name);
  requireSource(/\.(ttf|otf|ttc|otc|woff2?|zip)$/i.test(name));
  const artifact = {
    size: fields.size.parse(asset.size),
    sha256: fields.digest.parse(asset.digest).slice(7),
  };

  return { version, name, path, artifact };
}

export async function githubCandidates(
  session: FetchSession,
  query: string | number,
) {
  const fields = releaseMetadataSchema.shape;
  const path =
    typeof query === "number"
      ? "/repositories/" + String(fields.repositoryId.parse(query))
      : "/repos/" + fields.repository.parse(query);
  const repo = metadata(await session.get("github", path, 256 * 1024));
  const repository = releaseMetadataSchema.shape.repository.parse(
    repo.full_name,
  );
  requireSource(
    (typeof query === "number"
      ? repo.id === query
      : repository.toLowerCase() === query.toLowerCase()) &&
      repo.private === false,
  );
  const repositoryId = releaseMetadataSchema.shape.repositoryId.parse(repo.id);
  const base = "/repos/" + repository;
  const latest = metadata(
    await session.get("github", base + "/releases/latest", 2 * MiB),
  );
  positive(latest.id);
  const rows =
    typeof query === "number"
      ? []
      : metadataRows(
          await session.get("github", base + "/releases", 16 * MiB),
          30,
        );
  const seen = new Set<number>();
  return [latest, ...rows.filter((row) => row.id !== latest.id)].flatMap(
    (row) => {
      const releaseId = releaseMetadataSchema.shape.releaseId.parse(row.id);
      requireSource(!seen.has(releaseId));
      seen.add(releaseId);
      if (
        row.draft !== false ||
        row.prerelease !== false ||
        row.immutable !== true ||
        !releaseMetadataSchema.shape.tag.safeParse(row.tag_name).success
      )
        return [];
      requireSource(Array.isArray(row.assets) && row.assets.length <= 256);
      return row.assets.flatMap((value) => {
        const asset = record(value);
        const assetId = asset.id;
        positive(assetId);
        if (
          asset.state !== "uploaded" ||
          typeof asset.name !== "string" ||
          !/\.(ttf|otf|ttc|otc|woff2?|zip)$/i.test(asset.name) ||
          !releaseMetadataSchema.shape.assets.element.shape.name.safeParse(
            asset.name,
          ).success ||
          !releaseMetadataSchema.shape.assets.element.shape.digest.safeParse(
            asset.digest,
          ).success ||
          typeof asset.size !== "number" ||
          asset.size <= 0 ||
          asset.size > maxFontBytes
        )
          return [];
        const expected = releaseAsset(row, base, releaseId, assetId);
        return [
          {
            view: {
              name: expected.name,
              release: expected.version,
              latest: row === latest,
            },
            expected,
            input: {
              source: "github-releases" as const,
              repository,
              repositoryId,
              releaseId,
              assetId,
            },
          },
        ];
      });
    },
  );
}

export async function githubAsset(
  session: FetchSession,
  {
    repository,
    repositoryId,
    releaseId,
    assetId,
  }: Extract<FontIdentifier, { source: "github-releases" }>,
  expected?: ReturnType<typeof releaseAsset>,
) {
  const schema = releaseMetadataSchema.shape;
  schema.repository.parse(repository);
  positive(repositoryId);
  positive(releaseId);
  positive(assetId);
  const base = "/repos/" + repository;
  const repo = metadata(await session.get("github", base, 256 * 1024));
  requireSource(
    repo.id === repositoryId &&
      repo.full_name === repository &&
      repo.private === false,
  );
  const response = await session.get(
    "github",
    base + "/releases/" + String(releaseId),
    2 * MiB,
  );
  const release = metadata(response);
  const { version, name, path, artifact } = releaseAsset(
    release,
    base,
    releaseId,
    assetId,
  );
  if (expected)
    requireSource(
      expected.version === version &&
        expected.name === name &&
        expected.artifact.sha256 === artifact.sha256 &&
        expected.artifact.size === artifact.size,
    );
  const bytes = await download(session, "github", path, artifact, repositoryId);
  return {
    version,
    bytes,
    identity: JSON.stringify([repositoryId, releaseId, assetId]),
    filename: /\.otc$/i.test(name)
      ? /^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}\.otc$/i.test(name)
        ? name
        : "asset-" + sha256Hex(name) + ".otc"
      : "asset-" + String(assetId) + name.slice(name.lastIndexOf(".")),
    evidence: {
      source: "github-releases" as const,
      repository,
      repositoryId,
      releaseId,
      assetId,
      tag: version,
      name,
      artifact,
      responseSha256: sha256Hex(response),
    },
  };
}

export async function fontsourceCandidates(
  session: FetchSession,
  query: string,
) {
  const rows = metadataRows(
    await session.get("fontsourceApi", "/v1/fonts", 8 * MiB),
    10000,
  );
  const key = fontFamilyKey(query.trim());
  const seen = new Set<string>();
  const fields = fontsourceResponseSchema.shape;
  return rows
    .flatMap((row) => {
      const id = fields.id.safeParse(row.id),
        family = fields.family.safeParse(row.family),
        subsets = fields.subsets.safeParse(row.subsets);
      if (
        !id.success ||
        !family.success ||
        !subsets.success ||
        /[\p{Cc}\p{Cf}\p{Cs}]/u.test(family.data) ||
        !family.data.trim()
      )
        return [];
      requireSource(!seen.has(id.data));
      seen.add(id.data);
      if (!fontFamilyKey(family.data).includes(key) && !id.data.includes(key))
        return [];
      const license =
        typeof row.license === "string" &&
        /^[a-zA-Z0-9 .+-]{1,128}$/.test(row.license)
          ? row.license
          : undefined;
      const version =
        row.npmVersion === undefined
          ? undefined
          : fields.npmVersion.parse(row.npmVersion);
      return [
        {
          id: id.data,
          version,
          view: {
            name: family.data,
            subsets: [...new Set(subsets.data)],
            ...(license && { license }),
          },
        },
      ];
    })
    .sort((a, b) => a.view.name.localeCompare(b.view.name, "en"));
}

export async function latestFontsource(
  session: FetchSession,
  row: Awaited<ReturnType<typeof fontsourceCandidates>>[number],
  subset: string,
  db: DatabaseSync,
) {
  requireSource(row.view.subsets.includes(subset));
  const info = await fontsourceDetail(session, row.id);
  requireSource(
    info.api.family === row.view.name &&
      (!row.version || row.version === info.api.npmVersion) &&
      (!row.view.license || row.view.license === info.license),
  );
  const input = {
    source: "fontsource" as const,
    id: row.id,
    subset,
    format: "woff2" as const,
    version: info.api.npmVersion,
  };
  return { input, files: await fontsourceFamily(session, input, db, info) };
}

async function fontsourceDetail(session: FetchSession, id: string) {
  const detail = await session.get(
    "fontsourceApi",
    "/v1/fonts/" + id,
    256 * 1024,
  );
  const response = metadata(detail);
  const api = fontsourceResponseSchema.strip().parse(response);
  // Empty variants alone can also mean incomplete static metadata.
  const variableOnly = Object.keys(api.variants).length === 0;
  if (variableOnly) {
    const packages = record(response.packages);
    requireSource(
      api.variable &&
        Object.keys(packages).length === 1 &&
        packages.variable === api.npmVersion,
    );
  }
  const staticVersion =
    variableOnly || response.packages === undefined
      ? undefined
      : record(response.packages).static;
  return {
    detail,
    api,
    variableOnly,
    staticVersion,
    license: response.license,
  };
}
async function fontsourceManifest(session: FetchSession, pkg: string) {
  const manifest = await session.get(
    "manifest",
    "/v1/package/npm/" + pkg + "/flat",
    4 * MiB,
  );
  return {
    hash: sha256Hex(manifest),
    files: list(metadata(manifest).files, 20000).map(record),
  };
}

export type FontsourceFamily = Omit<
  Extract<FontIdentifier, { source: "fontsource" }>,
  "style" | "weight"
>;

export async function currentFontsourceFamily(
  session: FetchSession,
  key: Omit<FontsourceFamily, "version">,
  db: DatabaseSync,
) {
  requireFontsourceContinuity(db);
  const info = await fontsourceDetail(session, key.id);
  return fontsourceFamily(
    session,
    { ...key, version: info.api.npmVersion },
    db,
    info,
  );
}

export async function fontsourceFamily(
  session: FetchSession,
  input: FontsourceFamily,
  db: DatabaseSync,
  selected?: Awaited<ReturnType<typeof fontsourceDetail>>,
) {
  const { id, version, subset, format } = input;
  const fields = fontsourceMetadataSchema.shape;
  fields.api.shape.id.parse(id);
  fields.api.shape.version.parse(version);
  fields.selection.shape.subset.parse(subset);
  requireSource(Object.is(format, "woff") || Object.is(format, "woff2"));
  const generation = requireFontsourceContinuity(db);
  const info = selected ?? (await fontsourceDetail(session, id));
  const { api, variableOnly } = info;
  const weights: (number | "wght")[] = variableOnly ? ["wght"] : api.weights;
  assertFamilyFileCount(weights.length * api.styles.length);
  requireSource(!variableOnly || format === "woff2");
  requireSource(
    api.id === id &&
      api.npmVersion === version &&
      api.subsets.includes(subset) &&
      new Set(api.weights).size === api.weights.length &&
      new Set(api.styles).size === api.styles.length,
  );
  for (const [weight, variants] of Object.entries(api.variants))
    for (const [style, subsets] of Object.entries(variants))
      if (Object.hasOwn(subsets, subset))
        requireSource(
          api.weights.includes(Number(weight)) &&
            api.styles.some((s) => s === style),
        );
  const manifest = await fontsourceManifest(
    session,
    `@fontsource${variableOnly ? "-variable" : ""}/${id}@${version}`,
  );
  const shared = { ...info, manifest };
  return weights.flatMap((weight) =>
    api.styles.map((style) => () => {
      requireSource(requireFontsourceContinuity(db) === generation);
      return fontsourceFile(session, { ...input, weight, style }, db, shared);
    }),
  );
}

export async function fontsourceFile(
  session: FetchSession,
  {
    id,
    version,
    subset,
    style,
    weight,
    format,
  }: Extract<FontIdentifier, { source: "fontsource" }>,
  db: DatabaseSync,
  shared?: Awaited<ReturnType<typeof fontsourceDetail>> & {
    manifest: Awaited<ReturnType<typeof fontsourceManifest>>;
  },
) {
  const fields = fontsourceMetadataSchema.shape;
  fields.api.shape.id.parse(id);
  fields.api.shape.version.parse(version);
  fields.selection.shape.subset.parse(subset);
  fields.selection.shape.style.parse(style);
  const variable = weight === "wght";
  if (!variable) fields.selection.shape.weight.parse(weight);
  requireSource(
    Object.is(format, "woff2") || (!variable && Object.is(format, "woff")),
  );
  const pkg = `@fontsource${variable ? "-variable" : ""}/${id}@${version}`;
  const variantName = `${subset}-${weight}-${style}.${format}`;
  const name = `${id}-${variantName}`;
  const path = "/files/" + name;
  const identity = pkg + path;
  const generation = requireFontsourceContinuity(db);
  const { detail, api, variableOnly, staticVersion } =
    shared ?? (await fontsourceDetail(session, id));
  requireSource(
    api.id === id &&
      api.npmVersion === version &&
      api.subsets.filter((s) => s === subset).length === 1 &&
      api.styles.filter((s) => s === style).length === 1,
  );
  // The short CDN path identifies a static variant only. Never fetch it.
  const npmUrl = "https://cdn.jsdelivr.net/npm/" + identity;
  const staticUrl = `https://cdn.jsdelivr.net/fontsource/fonts/${id}@${version}/${variantName}`;
  const variants =
    variable && variableOnly
      ? api.weights
      : api.weights.filter((w) => {
          if (!variable && w !== weight) return false;
          const url = api.variants[String(w)]?.[style]?.[subset]?.url[format];
          return (
            url === npmUrl ||
            (!variable && staticVersion === version && url === staticUrl)
          );
        });
  requireSource(
    variants.length &&
      new Set(variants).size === variants.length &&
      (!variable || api.variable),
  );
  const manifest = shared?.manifest ?? (await fontsourceManifest(session, pkg));
  const files = manifest.files.filter((f) => f.name === path);
  const file = files[0];
  if (!file) throw fetchFailure("FONT_FETCH_MISSING");
  requireSource(
    files.length === 1 &&
      typeof file.hash === "string" &&
      file.hash.length === 44,
  );
  positive(file.size);
  const hash = Buffer.from(file.hash, "base64");
  requireSource(hash.length === 32 && hash.toString("base64") === file.hash);
  const artifact = { size: file.size, sha256: hash.toString("hex") };
  const check = () => {
    session.check();
    requireSource(requireFontsourceContinuity(db) === generation);
    checkFontsourcePin(db, identity, artifact);
  };
  check();
  const bytes = await download(
    session,
    "fontsource",
    "/npm/" + pkg + path,
    artifact,
  );
  return {
    version,
    bytes,
    identity,
    filename: "fontsource-" + sha256Hex(identity) + "." + format,
    check,
    evidence: {
      source: "fontsource" as const,
      path: identity,
      version,
      subset,
      family: api.family,
      upstreamVersion: api.version,
      responseSha256: sha256Hex(detail),
      manifestSha256: manifest.hash,
      artifact,
      weight,
      style,
      variants,
    },
  };
}

// A trusted local APT reader may supply the plain stream when the mirror
// only publishes compressed indexes. It cannot supply the expected digest.
export interface DebianFetchPolicy extends DebianTrust {
  localRelease?: (signal: AbortSignal) => Promise<ReleaseFiles>;
  packages?: (index: FontBlob, signal: AbortSignal) => Promise<DebianIndex>;
}

export function debianPackages(policy: DebianFetchPolicy, db: DatabaseSync) {
  const { target, base, indexPath, verify, acceptRelease, checkRelease } =
    debianVerifier(policy, db);
  const { packages, localRelease } = policy;
  let current:
    { date: number; releaseSha256: string; checkedAt: number } | undefined;
  async function search(session: FetchSession, query: string) {
    if (!localRelease || !packages) throw fetchFailure("FONT_FETCH_MISSING");
    const previous = current;
    const files = await session.wait(localRelease(session.signal));
    session.check();
    const {
      date,
      releaseSha256,
      expiresAt,
      now,
      evidence: { index },
    } = verify(files, previous);
    const check = () => {
      session.check();
      requireSource(
        current === previous && Date.now() >= now && Date.now() < expiresAt,
      );
    };
    check();
    if (index.size > 256 * MiB) throw fetchFailure("FONT_FETCH_SIZE");
    const source = await session.wait(packages({ ...index }, session.signal));
    check();
    requireSource(!("bytes" in source && "chunks" in source));
    const names = debianFontNames(source, index, target.architecture, check);
    check();
    acceptRelease(date, releaseSha256);
    const key = query.trim().toLowerCase();
    return names
      .filter((name) => name.includes(key))
      .map((name) => ({
        view: { name },
        input: { source: "debian-main" as const, packageName: name },
        expected: { date, releaseSha256, expiresAt, now },
      }));
  }
  async function resolve(
    session: FetchSession,
    packageName: string,
    expected?: {
      date: number;
      releaseSha256: string;
      expiresAt: number;
      now: number;
    },
  ) {
    if (expected) {
      requireSource(
        Date.now() >= expected.now && Date.now() < expected.expiresAt,
      );
      checkRelease(expected.date, expected.releaseSha256);
    }
    requireSource(
      typeof packageName === "string" &&
        /^[a-z0-9][a-z0-9+.-]{1,126}$/.test(packageName),
    );
    const path = base + "InRelease";
    const signed = await session.get(
      "debian",
      "/debian/" + path,
      MiB + 65536 + 64,
      undefined,
      "debian",
    );
    const { date, releaseSha256, expiresAt, now, evidence } = verify(
      { inRelease: { bytes: signed, path } },
      current,
    );
    if (expected)
      requireSource(
        date === expected.date &&
          releaseSha256 === expected.releaseSha256 &&
          now >= expected.now &&
          now < expected.expiresAt,
      );
    let snapshot = current;
    let accepted = false;
    const check = () => {
      session.check();
      if (accepted) checkRelease(date, releaseSha256);
      const time = Date.now();
      requireSource(
        snapshot === current &&
          time >= now &&
          time >= (snapshot?.checkedAt ?? 0) &&
          time < expiresAt,
      );
    };
    check();
    const { index } = evidence;
    if (index.size > 256 * MiB || (!packages && index.size > maxBufferedIndex))
      throw fetchFailure("FONT_FETCH_SIZE");
    const source = packages
      ? await session.wait(packages({ ...index }, session.signal))
      : {
          bytes: await session.get(
            "debian",
            "/debian/" + base + indexPath,
            maxBufferedIndex,
            index.size,
            "debian",
          ),
        };
    check();
    requireSource(!("bytes" in source && "chunks" in source));
    const pkg = findDebianFont(
      source,
      index,
      target.architecture,
      packageName,
      check,
    );
    check();
    acceptRelease(date, releaseSha256);
    accepted = true;
    snapshot = { date, releaseSha256, checkedAt: Date.now() };
    current = snapshot;
    const bytes = await download(
      session,
      "debian",
      "/debian/" + pkg.filename,
      pkg.artifact,
    );
    check();
    return {
      version: pkg.version,
      bytes,
      filename: "package.deb",
      identity: pkg.filename,
      check,
      evidence: {
        source: "debian-main" as const,
        ...target,
        ...evidence,
        packageName,
        date,
        releaseSha256,
        expiresAt,
        packageArchitecture: pkg.architecture,
        path: pkg.filename,
        version: pkg.version,
        artifact: pkg.artifact,
      },
    };
  }
  return Object.assign(resolve, { search });
}
