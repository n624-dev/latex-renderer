import { lstatSync, readFileSync } from "node:fs";
import { validReleaseVersion } from "../../../deploy/scripts/release-version.mjs";

// Both src and dist are one level below the package root. Only read
// immutable source files from the same installed release as this module.
function read(path: string, limit: number) {
  const url = new URL(path, import.meta.url);
  const stat = lstatSync(url);
  if (!stat.isFile() || stat.size < 1 || stat.size > limit)
    throw new Error("Invalid review bundle");
  const bytes = readFileSync(url);
  if (bytes.length !== stat.size) throw new Error("Incomplete review bundle");
  return bytes;
}

function metadata(path: string) {
  const bytes = read(path, 64 * 1024);
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  ) as Record<string, unknown>;
}

// Trust comes from the verified server installation. A manifest on its
// own cannot authenticate a checkout or enable a source.
export function readReviewBundle() {
  const release = metadata("../../../.latex-renderer-release.json");
  const version = validReleaseVersion(
    metadata("../../../package.json").version,
  );
  const { commit } = release;
  if (
    release.schemaVersion !== 1 ||
    release.version !== version ||
    release.tag !== "v" + version ||
    release.validationOnly !== undefined ||
    release.repository !== "n624-dev/latex-renderer" ||
    release.provenance !== "github-artifact-attestation" ||
    typeof commit !== "string" ||
    !/^[a-f0-9]{40}$/.test(commit)
  )
    throw new Error("Invalid review release");
  return {
    version,
    commit,
    bytes: read("../font-review-ledger.json", 8 * 1024 ** 2),
  };
}
