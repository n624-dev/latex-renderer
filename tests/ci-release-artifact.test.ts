import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { releaseAttestationArgs } from "../deploy/scripts/release-attestation.mjs";
import {
  verifyCiReleaseArtifact,
  verifyCiValidationArtifact,
  validationAttestationArgs,
} from "../deploy/scripts/ci-release-artifact.mjs";

const roots: string[] = [];
const tag = "v9.2.0-rc.1",
  commit = "a".repeat(40);
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function fixture(overrides: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "ci-release-artifact-"));
  roots.push(root);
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
  return { artifact, tag, commit, digest };
}

it("pins both entries to the same repository, workflow, tag and commit", () => {
  const args = releaseAttestationArgs({
    artifact: "/artifact.tar.gz",
    tag,
    commit,
  });
  expect(args).toEqual([
    "attestation",
    "verify",
    "/artifact.tar.gz",
    "--repo",
    "n624-dev/latex-renderer",
    "--signer-workflow",
    "n624-dev/latex-renderer/.github/workflows/server-release.yml",
    "--source-ref",
    `refs/tags/${tag}`,
    "--source-digest",
    commit,
    "--predicate-type",
    "https://slsa.dev/provenance/v1",
    "--deny-self-hosted-runners",
  ]);
  expect(
    releaseAttestationArgs({ artifact: "/a", tag, commit, bundle: "/proof" }),
  ).toContain("--bundle");
});

it.each([
  { tag: "../evil" },
  { tag: "v9.2.0-beta.1" },
  { commit: "main" },
  { commit: "b".repeat(39) },
  { artifact: "--help" },
  { bundle: "relative" },
])("rejects unpinned inputs before verification: %j", (invalid) => {
  expect(() =>
    releaseAttestationArgs({ artifact: "/a", tag, commit, ...invalid }),
  ).toThrow();
});

it("accepts a matching fixture only after the verifier succeeds (mock signature)", async () => {
  const pin = await fixture();
  const verify = vi.fn();
  await expect(verifyCiReleaseArtifact(pin, verify)).resolves.toEqual({
    tag,
    commit,
    digest: pin.digest,
  });
  expect(verify).toHaveBeenCalledExactlyOnceWith(releaseAttestationArgs(pin));
});

it("never parses or accepts an artifact after signature verification fails", async () => {
  const pin = await fixture();
  await expect(
    verifyCiReleaseArtifact(pin, () => {
      throw new Error("untrusted signature");
    }),
  ).rejects.toThrow("untrusted signature");
});

it("passes a portable proof to the same source-pinned verifier (mock signature)", async () => {
  const pin = await fixture();
  const verify = vi.fn();
  await verifyCiReleaseArtifact(
    { ...pin, attestationBundle: "/proof.jsonl" },
    verify,
  );
  expect(verify).toHaveBeenCalledExactlyOnceWith(
    releaseAttestationArgs({ ...pin, bundle: "/proof.jsonl" }),
  );
});

it("rejects a changed artifact before invoking the verifier", async () => {
  const pin = await fixture();
  await writeFile(pin.artifact, "changed");
  const verify = vi.fn();
  await expect(verifyCiReleaseArtifact(pin, verify)).rejects.toThrow("digest");
  expect(verify).not.toHaveBeenCalled();
});

it("rejects a symlink artifact before invoking the verifier", async () => {
  const pin = await fixture();
  const link = `${pin.artifact}.link`;
  await symlink(pin.artifact, link);
  const verify = vi.fn();
  await expect(
    verifyCiReleaseArtifact({ ...pin, artifact: link }, verify),
  ).rejects.toThrow("regular file");
  expect(verify).not.toHaveBeenCalled();
});

it.each([
  { commit: "b".repeat(40) },
  { repository: "other/repository" },
  { schemaVersion: 2 },
  { requiredNodeMajor: 99 },
  { supportedNodeMajors: [26] },
  { supportedNodeMajors: [24, 27] },
  { tag: "v9.3.0-rc.1" },
])(
  "rejects mismatched envelope even with mocked valid signature: %j",
  async (override) => {
    await expect(
      verifyCiReleaseArtifact(await fixture(override), vi.fn()),
    ).rejects.toThrow("metadata");
  },
);

it("keeps the CI entry read-only and outside the production helper dispatch", async () => {
  for (const name of ["update-manager.mjs", "update-manager-helper.mjs"]) {
    const source = await readFile(`deploy/scripts/${name}`, "utf8");
    expect(source).toContain("Draft releases cannot be installed");
    expect(source).toContain("release?.immutable !== true");
    expect(source).toContain("releaseAttestationArgs({");
    expect(source).not.toContain("ci-release-artifact");
  }
  const workflow = await readFile(
    ".github/workflows/server-release.yml",
    "utf8",
  );
  expect(
    workflow.indexOf("node deploy/scripts/ci-release-artifact.mjs"),
  ).toBeLessThan(workflow.indexOf("gh release upload"));
  expect(workflow).toContain("sha256sum --strict --check");
  expect(workflow).not.toContain("pull_request:");
});

it("pins branch validation to its separate workflow and source commit", async () => {
  const pin = {
    ...(await fixture({ validationOnly: true })),
    sourceRef: "refs/heads/fix/example",
  };
  const verify = vi.fn();
  await verifyCiValidationArtifact(pin, verify);
  const args = verify.mock.calls[0]?.[0] as string[];
  expect(args).toContain(
    "n624-dev/latex-renderer/.github/workflows/server-update-validation.yml",
  );
  expect(args).toContain(pin.sourceRef);
  expect(args).toContain(commit);
  expect(args).toContain("--deny-self-hosted-runners");
  expect(args).not.toContain(`refs/tags/${tag}`);
});
it.each([
  "refs/tags/v9.2.0-rc.1",
  "refs/pull/1/merge",
  "refs/heads/../main",
  "refs/heads/main.lock",
  "refs/heads/a//b",
  "main",
  "",
])("rejects invalid validation source refs: %s", (sourceRef) => {
  expect(() =>
    validationAttestationArgs({ artifact: "/a", tag, commit, sourceRef }),
  ).toThrow();
});
it("rejects cross-mode artifacts even when the attestation verifier is mocked successful", async () => {
  await expect(
    verifyCiReleaseArtifact(await fixture({ validationOnly: true }), vi.fn()),
  ).rejects.toThrow("metadata");
  await expect(
    verifyCiValidationArtifact(
      { ...(await fixture()), sourceRef: "refs/heads/main" },
      vi.fn(),
    ),
  ).rejects.toThrow("metadata");
});
it("rejects validation tampering and signature failures before accepting branch metadata", async () => {
  const pin = {
    ...(await fixture({ validationOnly: true })),
    sourceRef: "refs/heads/main",
  };
  await expect(
    verifyCiValidationArtifact(pin, () => {
      throw new Error("bad signature");
    }),
  ).rejects.toThrow("bad signature");
  await writeFile(pin.artifact, "tampered");
  const verify = vi.fn();
  await expect(verifyCiValidationArtifact(pin, verify)).rejects.toThrow(
    "digest",
  );
  expect(verify).not.toHaveBeenCalled();
});

it("keeps validation manual, source-pinned, short-lived and unable to publish", async () => {
  const workflow = await readFile(
    ".github/workflows/server-update-validation.yml",
    "utf8",
  );
  expect(workflow).toContain("workflow_dispatch:");
  for (const forbidden of [
    "pull_request:",
    "push:",
    "schedule:",
    "contents: write",
    "gh release",
    "git push",
    "actions/cache",
    "secrets.",
  ])
    expect(workflow).not.toContain(forbidden);
  expect(workflow).toContain("retention-days: 1");
  expect(workflow).toContain(
    "artifact-ids: ${{ needs.build.outputs.artifact-id }}",
  );
  expect(workflow).toContain(
    "artifact-ids: ${{ needs.verify.outputs.artifact-id }}",
  );
  expect(workflow).toContain("ref: ${{ github.sha }}");
  expect(workflow).toContain("ref: ${{ needs.build.outputs.commit }}");
  expect(workflow).toContain("deploy/ci/update-e2e.mjs");
  expect(workflow).toContain("deploy/ci/provision-update-host.mjs");
  expect(workflow).toContain("--validation-only");
});

it("requires the predecessor host in release CI and allows targeting it in branch validation", async () => {
  const release = await readFile(
    ".github/workflows/server-release.yml",
    "utf8",
  );
  const validation = await readFile(
    ".github/workflows/server-update-validation.yml",
    "utf8",
  );
  expect(release).toMatch(
    /update-e2e:[\s\S]+- baseline: predecessor\s+architecture: amd64/,
  );
  expect(release).toMatch(
    /- baseline: managed-predecessor\s+architecture: amd64/,
  );
  expect(release).toMatch(
    /- baseline: policy-predecessor\s+architecture: amd64/,
  );
  expect(release).toMatch(
    /update-e2e:\s+needs: \[build, verify\][\s\S]+- baseline: current-stable\s+architecture: amd64/,
  );
  expect(release).toMatch(
    /stable\)[\s\S]+verify-release-candidate-promotion\.mjs[\s\S]+git show "\$\{CANDIDATE_TAG\}:docs\/self-hosting-release\.json"[\s\S]+echo "promotion-stable=\$published" >> "\$GITHUB_OUTPUT"/,
  );
  expect(release).toContain(
    "promotion-stable: ${{ steps.source.outputs.promotion-stable }}",
  );
  expect(release).toContain(
    "CI_PROMOTION_STABLE: ${{ needs.build.outputs.promotion-stable }}",
  );
  expect(release).toContain('CI_PROMOTION_STABLE="$CI_PROMOTION_STABLE"');
  expect(release).toMatch(/upload-draft:\s+needs: \[[^\]]*\bupdate-e2e\b/);
  expect(validation).toContain(
    "options: [all, current-stable, previous-stable, predecessor, transition]",
  );
  expect(validation).toContain(
    `inputs.baseline == 'current-stable' && '["current-stable"]'`,
  );
  expect(validation).toContain(
    `format('["legacy","installed","current-stable","previous-stable"`,
  );
  expect(validation).not.toContain("CI_PROMOTION_STABLE");
  expect(release).toContain('["legacy","installed","configured-predecessor"]');
  expect(validation).toContain(
    'inputs.baseline == \'predecessor\' && \'["previous-stable","predecessor","managed-predecessor","policy-predecessor"]\'',
  );
  expect(validation).toContain(
    '"compact-origin","predecessor","managed-predecessor","policy-predecessor"{0}',
  );
  expect(validation).toContain(
    "vars.SERVER_UPDATE_PREDECESSOR_TAG != '' && ',\"configured-predecessor\"'",
  );
  for (const workflow of [release, validation]) {
    expect(workflow).toContain(
      "CI_UPDATE_PREDECESSOR_TAG: ${{ matrix.baseline == 'configured-predecessor' && vars.SERVER_UPDATE_PREDECESSOR_TAG || '' }}",
    );
    expect(workflow).toContain(
      'CI_UPDATE_PREDECESSOR_TAG="$CI_UPDATE_PREDECESSOR_TAG"',
    );
  }
});

it("requires the same run's native transition matrix before uploading a draft", async () => {
  const workflow = (name: string) =>
    readFile(`.github/workflows/${name}.yml`, "utf8");
  const release = await workflow("server-release");
  const validation = await workflow("server-update-validation");
  for (const source of [release, validation]) {
    const lane = source
      .split("  installed-transition:\n")[1]
      ?.split("  update-e2e:\n")[0];
    expect(lane).toContain(
      "uses: ./.github/workflows/installed-transition.yml",
    );
    expect(lane).toContain("commit: ${{ needs.build.outputs.commit }}");
    expect(lane).toContain(
      "artifact-id: ${{ needs.verify.outputs.artifact-id }}",
    );
  }
  expect(release).toMatch(
    /upload-draft:\s+needs: \[build, verify, update-e2e, client-migration, winget, homebrew, installed-transition\]/,
  );
  const matrix = await workflow("installed-transition");
  expect(
    release.split("  installed-transition:\n")[1]?.split("  update-e2e:\n")[0],
  ).not.toContain("cell:");
  expect(validation).toContain("cell: ${{ inputs.transition_cell }}");
  expect(matrix).toMatch(/cell:\s+type: string\s+default: all/);
  for (const axis of [
    ["amd64", "arm64"],
    ["classic", "compact"],
    ["debian", "ubuntu"],
  ])
    expect(matrix).toContain(
      `inputs.cell == 'all' && '${JSON.stringify(axis)}'`,
    );
  expect(matrix).toContain("baseline: [earliest]");
  const latest =
    /fromJSON\(inputs\.cell == 'all' && '(\[[^']+\])' \|\| '\[\]'\)/.exec(
      matrix,
    )?.[1] ?? "";
  expect(JSON.parse(latest)).toEqual([
    {
      architecture: "amd64",
      mode: "classic",
      image: "debian",
      baseline: "latest",
    },
    {
      architecture: "arm64",
      mode: "compact",
      image: "ubuntu",
      baseline: "latest",
    },
  ]);
  for (const image of ["debian", "ubuntu"])
    for (const arch of ["amd64", "arm64"])
      for (const mode of ["classic", "compact"])
        expect(validation).toContain(`- ${image}-${arch}-${mode}\n`);
  expect(matrix).toMatch(/debian:trixie-slim@sha256:[a-f0-9]{64}/);
  expect(matrix).toMatch(/ubuntu:24\.04@sha256:[a-f0-9]{64}/);
  expect(matrix).toContain("digest-mismatch: error");
  expect(matrix).toContain("if-no-files-found: error");
  expect(matrix).not.toMatch(/continue-on-error|: write|run-id:/);
});
