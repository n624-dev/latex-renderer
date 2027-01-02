import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";

const defaultSource = { tag: "v9.2.0-rc.1", commit: "a".repeat(40) };
export async function fixture(
  overrides: Record<string, unknown> = {},
  { tag, commit } = defaultSource,
) {
  const root = await mkdtemp(join(tmpdir(), "ci-release-artifact-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const top = `latex-renderer-server-${tag.slice(1)}`;
  const source = join(root, top);
  await mkdir(source);
  await writeFile(
    join(source, ".latex-renderer-release.json"),
    JSON.stringify({
      schemaVersion: 1,
      tag,
      commit,
      version: tag.slice(1),
      repository: "n624-dev/latex-renderer",
      requiredNodeMajor: 24,
      packageManager: "pnpm@11.0.0",
      validatedCandidateTag: null,
      provenance: "github-artifact-attestation",
      ...overrides,
    }),
  );
  await writeFile(
    join(source, "package.json"),
    JSON.stringify({
      version: tag.slice(1),
      packageManager: "pnpm@11.0.0",
    }),
  );
  const artifact = join(root, "candidate.tar.gz");
  execFileSync("tar", ["-czf", artifact, "-C", root, top]);
  const digest = `sha256:${createHash("sha256")
    .update(await readFile(artifact))
    .digest("hex")}`;
  return { artifact, tag, commit, digest, source };
}
