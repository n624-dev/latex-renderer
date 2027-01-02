import {
  reviewedFontRecordSchema,
  type FontSource,
  type ReviewedFontRecord,
} from "@latex-renderer/contracts/font-supply";
import {
  SourcePathIndex,
  sourcePathIssue,
} from "@latex-renderer/shared/source-path";

export function catalogueKey(pin: FontSource) {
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
    ...(license
      ? [
          license.licenseText,
          license.evidence,
          ...license.documents.map((d) => d.blob),
        ]
      : []),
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

export function indexFontSnapshot(records: readonly ReviewedFontRecord[]) {
  if (records.length > 4096) return;
  const rows = new Map<string, ReviewedFontRecord>();
  const destinations = new Map<string, string>();
  const sizes = new Map<string, number>();
  const members = new Map<string, SourcePathIndex>();
  let bytes = 0;
  for (const input of records) {
    const parsed = reviewedFontRecordSchema.safeParse(input);
    if (!parsed.success) return;
    const row = parsed.data;
    bytes += Buffer.byteLength(JSON.stringify(row));
    const id = catalogueKey(row.entry.source);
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
  }
  return rows;
}

export function validFontSnapshot(records: readonly ReviewedFontRecord[]) {
  return indexFontSnapshot(records) !== undefined;
}

type TransportRecord = Pick<
  ReviewedFontRecord,
  "path" | "member" | "releaseAssetPath"
> & {
  entry: { source: FontSource };
};

// Paths are relative to fixed roots. Adapters must establish publisher,
// version and subset trust before a record can enter the snapshot.
export function fontDestination({
  entry,
  path,
  member,
  releaseAssetPath,
}: TransportRecord) {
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
    case "fontsource": {
      const parts =
        /^@fontsource(-variable)?\/([a-z0-9-]+)@([0-9.]+)\/files\/([a-z0-9-]+\.woff2?)$/.exec(
          path,
        );
      if (
        !parts ||
        member !== null ||
        parts[3] !== version ||
        !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version)
      )
        return;
      const [, variable, id, , file] = parts;
      if (!id || !file || !file.startsWith(id + "-")) return;
      return new URL(
        `https://cdn.jsdelivr.net/npm/@fontsource${variable ?? ""}/${id}@${version}/files/${file}`,
      );
    }
  }
}
