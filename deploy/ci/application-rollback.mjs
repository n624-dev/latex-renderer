import { randomBytes } from "node:crypto";
import {
  copyFile,
  cp,
  lstat,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// Build a distinct same-schema publication on the disposable host. Only the
// rollback target carries the predecessor installer and controller unit.
/**
 * @param {{ root: string, candidate: string, publishedRoot: string,
 *   baselineRoot?: string, journalRoot: string }} options
 */
export async function publishRollbackFixture({
  root,
  candidate,
  publishedRoot,
  baselineRoot,
  journalRoot,
}) {
  const scripts = join(candidate, "deploy/scripts");
  const { updaterEnvelope } = await import(
    pathToFileURL(join(scripts, "updater-slots.mjs"))
  );
  const { recordTrustedBuild, readTrustedBuildReceipt } = await import(
    pathToFileURL(join(scripts, "release-assembly.mjs"))
  );
  const { publishRelease } = await import(
    pathToFileURL(join(scripts, "release-publication.mjs"))
  );
  const source = await mkdtemp(join(root, "rollback-"));
  try {
    await cp(publishedRoot, source, {
      recursive: true,
      verbatimSymlinks: true,
    });
    if (baselineRoot) {
      for (const path of [
        "deploy/scripts/install-updater.mjs",
        "deploy/systemd/latex-renderer-update-manager.service",
      ])
        await copyFile(join(baselineRoot, path), join(source, path));
    }
    const manifestPath = join(source, ".latex-renderer-release.json");
    const policyPath = join(source, "deploy/release-policy.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const policy = JSON.parse(await readFile(policyPath, "utf8"));
    const commit = randomBytes(20).toString("hex");
    const version = manifest.version;
    const releaseId = `v${version}-${commit.slice(0, 12)}`;
    await writeFile(
      manifestPath,
      JSON.stringify({ ...manifest, commit, rollbackCompatible: true }),
    );
    await writeFile(
      policyPath,
      JSON.stringify({ ...policy, rollbackCompatible: true }),
    );
    await writeFile(
      join(source, ".latex-renderer-updater.json"),
      JSON.stringify(await updaterEnvelope(source, { version, commit })) + "\n",
    );
    const proof = await readTrustedBuildReceipt(
      publishedRoot,
      basename(publishedRoot),
    );
    await recordTrustedBuild(source, proof, { replace: true });
    const releasesRoot = dirname(publishedRoot);
    await publishRelease({
      source,
      releaseId,
      releasesRoot,
      journalRoot,
      gid: (await lstat(publishedRoot)).gid,
    });
    return join(releasesRoot, releaseId);
  } finally {
    await rm(source, { recursive: true, force: true });
  }
}
