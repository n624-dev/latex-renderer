import { serverDirectory } from "./release-build-policy.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { URL } from "node:url";
import { releaseAttestationArgs } from "./release-attestation.mjs";
import { validateReleaseArchive } from "./release-archive.mjs";
import { assertValidatedCandidateTag } from "./release-version.mjs";

const maxBundleBytes = 1024 ** 3;

async function digestOf(bundle) {
  const info = await lstat(bundle);
  if (!info.isFile() || info.size < 1 || info.size > maxBundleBytes)
    throw new Error("Release artifact must be a bounded regular file");
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(bundle)) {
    size += chunk.length;
    if (size > maxBundleBytes) throw new Error("Release artifact is too large");
    hash.update(chunk);
  }
  return `sha256:${hash.digest("hex")}`;
}

// Read-only CI entry: it cannot install, invoke sudo, or grant the production
// manager permission to accept a draft. The caller pins the checked-out tag,
// commit and artifact digest; signatures are still mandatory before parsing.
const executeAttestation = (args) =>
  execFileSync("gh", args, {
    stdio: ["ignore", "inherit", "inherit"],
    timeout: 120_000,
  });

export function validationAttestationArgs(pin) {
  const sourceRef = pin.sourceRef;
  if (
    typeof sourceRef !== "string" ||
    !/^refs\/heads\/[A-Za-z0-9_./-]+$/.test(sourceRef) ||
    sourceRef.includes("..") ||
    sourceRef.includes("//") ||
    sourceRef
      .split("/")
      .some(
        (part) =>
          !part ||
          part.startsWith(".") ||
          part.endsWith(".") ||
          part.endsWith(".lock"),
      )
  )
    throw new Error("Validation must pin a valid branch ref");
  const args = releaseAttestationArgs(pin);
  args[args.indexOf("--signer-workflow") + 1] =
    "n624-dev/latex-renderer/.github/workflows/server-update-validation.yml";
  args[args.indexOf("--source-ref") + 1] = sourceRef;
  return args;
}

export function verifyCiReleaseArtifact(
  pin,
  verifyAttestation = executeAttestation,
) {
  return verifyCiArtifact(pin, verifyAttestation, false);
}
export function verifyCiValidationArtifact(
  pin,
  verifyAttestation = executeAttestation,
) {
  return verifyCiArtifact(pin, verifyAttestation, true);
}

async function verifyCiArtifact(
  { artifact, tag, commit, digest, attestationBundle, sourceRef },
  verifyAttestation,
  validationOnly,
) {
  const args = (
    validationOnly ? validationAttestationArgs : releaseAttestationArgs
  )({
    artifact,
    tag,
    commit,
    bundle: attestationBundle,
    sourceRef,
  });
  if (!/^sha256:[a-f0-9]{64}$/.test(digest ?? ""))
    throw new Error("Expected artifact SHA-256 is required");
  if ((await digestOf(artifact)) !== digest)
    throw new Error("Release artifact digest does not match CI pin");
  await verifyAttestation(args);
  const version = tag.slice(1),
    topLevel = serverDirectory(version);
  await validateReleaseArchive({
    bundle: artifact,
    topLevel,
    maxEntries: 50_000,
    maxExpandedBytes: 2 * 1024 ** 3,
    maxExpandedFileBytes: 256 * 1024 ** 2,
  });
  const readJson = (name) =>
    JSON.parse(
      execFileSync("tar", ["-xOzf", artifact, `${topLevel}/${name}`], {
        encoding: "utf8",
        maxBuffer: 64 * 1024,
        timeout: 30_000,
      }),
    );
  const manifest = readJson(".latex-renderer-release.json");
  const pkg = readJson("package.json");
  if (
    (validationOnly
      ? manifest?.validationOnly !== true
      : manifest?.validationOnly !== undefined) ||
    manifest?.schemaVersion !== 1 ||
    manifest?.version !== version ||
    manifest?.tag !== tag ||
    manifest?.commit !== commit ||
    manifest?.repository !== "n624-dev/latex-renderer" ||
    manifest?.provenance !== "github-artifact-attestation" ||
    manifest?.requiredNodeMajor !== 24 ||
    (manifest.supportedNodeMajors !== undefined &&
      JSON.stringify(manifest.supportedNodeMajors) !== "[24,26]") ||
    pkg?.version !== version ||
    !/^pnpm@\d+\.\d+\.\d+$/.test(manifest?.packageManager ?? "") ||
    manifest.packageManager !== pkg?.packageManager
  )
    throw new Error("CI artifact metadata does not match pinned release");
  assertValidatedCandidateTag(manifest.validatedCandidateTag, version);
  // Release CI checks out this exact tag. Branch validation also verifies
  // predecessor archives from other commits, which may predate the ledger.
  if (!validationOnly) {
    const name = "packages/renderer-core/font-review-ledger.json";
    const expected = await readFile(new URL(`../../${name}`, import.meta.url));
    const member = execFileSync(
      "tar",
      ["-xOzf", artifact, `${topLevel}/${name}`],
      {
        maxBuffer: 8 * 1024 ** 2,
        timeout: 30_000,
      },
    );
    if (!member.length || !member.equals(expected))
      throw new Error("Font review ledger differs from the release source");
  }
  if ((await digestOf(artifact)) !== digest)
    throw new Error("Release artifact changed during verification");
  return { tag, commit, digest };
}

if (isMainModule(import.meta.url)) {
  if (process.argv.length !== 6 && process.argv.length !== 7)
    throw new Error(
      "usage: ci-release-artifact.mjs ABSOLUTE_ARTIFACT TAG COMMIT sha256:DIGEST [ABSOLUTE_ATTESTATION]",
    );
  const [artifact, tag, commit, digest, attestationBundle] =
    process.argv.slice(2);
  const receipt = await verifyCiReleaseArtifact({
    artifact,
    tag,
    commit,
    digest,
    attestationBundle,
  });
  console.log(JSON.stringify(receipt));
}
