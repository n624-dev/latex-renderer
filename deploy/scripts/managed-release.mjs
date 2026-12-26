import { githubCliEnvironment, resolveGitHubCli } from "./github-cli.mjs";
import {
  serverArchive,
  serverAsset,
  serverDirectory,
} from "./release-build-policy.mjs";
import { createHash } from "node:crypto";
import { open, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { validReleaseVersion, isReleaseCandidate } from "./release-version.mjs";
import { releaseAttestationArgs } from "./release-attestation.mjs";
import { validateReleaseArchive } from "./release-archive.mjs";

const repo = "n624-dev/latex-renderer";
async function responseBytes(url, maximum) {
  const response = await globalThis.fetch(url, {
    signal: globalThis.AbortSignal.timeout(120_000),
    redirect: "error",
    headers: { "User-Agent": "latex-renderer-bootstrap" },
  });
  if (!response.ok || !response.body)
    throw new Error(`Release request failed: HTTP ${response.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maximum) throw new Error("Release metadata exceeds limit");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
const publicMetadata = async (path) =>
  JSON.parse(
    (
      await responseBytes(
        `https://api.github.com/repos/${repo}/${path}`,
        8 * 1024 ** 2,
      )
    ).toString(),
  );

export async function downloadPublishedRelease(
  requested,
  stage,
  github = publicMetadata,
) {
  const version = validReleaseVersion(requested.replace(/^v/, "")),
    tag = `v${version}`;
  const release = await github(`releases/tags/${tag}`);
  if (
    !Number.isSafeInteger(release?.id) ||
    release.id < 1 ||
    release.draft !== false ||
    release.immutable !== true ||
    release.tag_name !== tag ||
    release.prerelease !== isReleaseCandidate(version)
  )
    throw new Error("Bootstrap accepts only immutable published releases");
  const name = serverArchive(version);
  const asset = serverAsset(release.assets, name);
  const url = `https://github.com/${repo}/releases/download/${tag}/${name}`;
  if (
    !asset ||
    asset.browser_download_url !== url ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest ?? "") ||
    !Number.isSafeInteger(asset.size) ||
    asset.size < 1 ||
    asset.size > 1024 ** 3
  )
    throw new Error("Invalid immutable release asset");
  let object = (await github(`git/ref/tags/${tag}`)).object;
  for (let depth = 0; object?.type === "tag" && depth < 4; depth++) {
    if (!/^[a-f0-9]{40}$/.test(object.sha ?? ""))
      throw new Error("Invalid release tag object");
    object = (await github(`git/tags/${object.sha}`)).object;
  }
  if (object?.type !== "commit" || !/^[a-f0-9]{40}$/.test(object.sha ?? ""))
    throw new Error("Release tag has no commit");
  const artifact = join(stage, name),
    handle = await open(artifact, "wx", 0o600);
  const hash = createHash("sha256");
  let size = 0;
  try {
    const response = await globalThis.fetch(url, {
      signal: globalThis.AbortSignal.timeout(120_000),
    });
    if (!response.ok || !response.body)
      throw new Error("Release download failed");
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > asset.size) throw new Error("Release exceeds expected size");
      hash.update(chunk);
      let offset = 0;
      while (offset < chunk.length) {
        const written = await handle.write(
          chunk,
          offset,
          chunk.length - offset,
        );
        if (!written.bytesWritten)
          throw new Error("Release write made no progress");
        offset += written.bytesWritten;
      }
    }
  } finally {
    await handle.close();
  }
  if (size !== asset.size || `sha256:${hash.digest("hex")}` !== asset.digest)
    throw new Error("Release checksum mismatch");
  const proof = await github(
    `attestations/${encodeURIComponent(asset.digest)}`,
  );
  if (
    !Array.isArray(proof.attestations) ||
    !proof.attestations.length ||
    proof.attestations.length > 30
  )
    throw new Error("Release attestation missing");
  const bundle = join(stage, "attestation.jsonl");
  await writeFile(
    bundle,
    proof.attestations.map((a) => JSON.stringify(a.bundle)).join("\n") + "\n",
    { mode: 0o600, flag: "wx" },
  );
  const env = await githubCliEnvironment(stage);
  const verifier = await resolveGitHubCli(env);
  try {
    execFileSync(
      "/proc/self/fd/3",
      releaseAttestationArgs({ artifact, tag, commit: object.sha, bundle }),
      {
        stdio: ["ignore", "inherit", "inherit", verifier.fd],
        timeout: 120_000,
        killSignal: "SIGKILL",
        env,
      },
    );
  } finally {
    await verifier.close();
  }
  const topLevel = serverDirectory(version);
  await validateReleaseArchive({
    bundle: artifact,
    topLevel,
    maxEntries: 50_000,
    maxExpandedBytes: 2 * 1024 ** 3,
    maxExpandedFileBytes: 256 * 1024 ** 2,
  });
  execFileSync(
    "/usr/bin/tar",
    ["-xzf", artifact, "--no-same-owner", "--no-same-permissions", "-C", stage],
    { timeout: 120_000 },
  );
  return {
    source: join(stage, topLevel),
    version,
    commit: object.sha,
    releaseId: release.id,
  };
}
