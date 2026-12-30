import {
  copyFile,
  mkdtemp,
  mkdir,
  readdir,
  writeFile,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { fixture } from "./fixtures/ci-release-artifact.js";
import { stageBuilds } from "../deploy/ci/https-builds.mjs";
import {
  assertTrustedBuild,
  recordTrustedBuild,
} from "../deploy/scripts/release-assembly.mjs";
import { serverArchive } from "../deploy/scripts/release-build-policy.mjs";
import { releaseAttestationArgs } from "../deploy/scripts/release-attestation.mjs";
import {
  verifyCiReleaseArtifact,
  verifyCiValidationArtifact,
  validationAttestationArgs,
} from "../deploy/scripts/ci-release-artifact.mjs";

const tag = "v9.2.0-rc.1",
  commit = "a".repeat(40);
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

it("binds the exact empty ledger bytes to the attested server archive", async () => {
  const bytes = await readFile(
    "packages/renderer-core/font-review-ledger.json",
  );
  expect(JSON.parse(bytes.toString())).toEqual({
    schemaVersion: 1,
    complete: false,
    entries: [],
  });
  const original = await fixture();
  const changed = await fixture(
    {},
    { tag, commit },
    Buffer.concat([bytes, Buffer.from(" ")]),
  );
  const verify = vi.fn();
  await expect(
    verifyCiReleaseArtifact({ ...changed, digest: original.digest }, verify),
  ).rejects.toThrow("digest");
  expect(verify).not.toHaveBeenCalled();
  // Even a successful mock verifier and a recomputed archive pin cannot
  // substitute JSON-equivalent bytes, or omit the file.
  await expect(verifyCiReleaseArtifact(changed, verify)).rejects.toThrow(
    "ledger",
  );
  expect(verify).toHaveBeenCalledWith(releaseAttestationArgs(changed));
  const missing = await fixture({}, { tag, commit }, null);
  await expect(verifyCiReleaseArtifact(missing, verify)).rejects.toThrow();
});

it("includes the installed ledger in the existing sealed tree receipt", async () => {
  const pin = await fixture();
  await verifyCiReleaseArtifact(pin, vi.fn());
  const releaseId = tag + "-" + commit.slice(0, 12);
  await recordTrustedBuild(pin.source, {
    archiveSha256: pin.digest.slice(7),
    buildOutputTreeSha256: "b".repeat(64),
    signerSha256: null,
  });
  await assertTrustedBuild(pin.source, releaseId);
  await writeFile(
    join(pin.source, "packages/renderer-core/font-review-ledger.json"),
    "{}\n",
  );
  await expect(assertTrustedBuild(pin.source, releaseId)).rejects.toThrow(
    "recorded build tree",
  );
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

it("stages only A after independent branch verification of both archives (mock signatures)", async () => {
  const temp = await mkdtemp(join(tmpdir(), "https-builds-"));
  onTestFinished(() => rm(temp, { recursive: true, force: true }));
  const sourceRef = "refs/heads/test/v1.13-hosts";
  async function build(dir: string, version: string, commit: string) {
    const root = join(temp, dir);
    await mkdir(root);
    const pin = await fixture(
      { validationOnly: true },
      { tag: "v" + version, commit },
    );
    const name = serverArchive(version);
    const artifact = join(root, name);
    const bundle = join(root, "PROVENANCE.jsonl");
    await copyFile(pin.artifact, artifact);
    await writeFile(bundle, JSON.stringify({ commit }));
    await writeFile(
      join(root, "SHA256SUMS"),
      pin.digest.slice(7) + "  " + name + "\n",
    );
    return {
      version,
      commit,
      name,
      artifact,
      bundle,
      digest: pin.digest,
      args: validationAttestationArgs({ ...pin, artifact, bundle, sourceRef }),
    };
  }
  const rc = (candidate: number, minor = 13) => `1.${minor}.0-rc.${candidate}`;
  const a = await build("previous-validation", rc(9), commit);
  const b = await build("validation-assets", rc(10), "b".repeat(40));
  const previous = {
    commit: a.commit,
    version: a.version,
    runId: 1,
    attempt: 1,
  };
  const current = {
    commit: b.commit,
    version: b.version,
    runId: 2,
    attempt: 1,
  };
  const output = join(temp, "https-predecessor");
  const verify = vi.fn();
  for (const invalid of [
    { ...previous, commit: b.commit },
    { ...previous, version: b.version },
    { ...previous, runId: current.runId },
    { ...previous, version: rc(11) },
    { ...previous, version: rc(2, 12) },
    { ...previous, version: "1.13.0" },
  ])
    await expect(stageBuilds(temp, invalid, current, verify)).rejects.toThrow();
  expect(verify).not.toHaveBeenCalled();
  await expect(
    stageBuilds(
      temp,
      { ...previous, commit: "c".repeat(40) },
      current,
      vi.fn(),
    ),
  ).rejects.toThrow("metadata");
  for (const rejected of [a, b]) {
    await expect(
      stageBuilds(temp, previous, current, (args: string[]) => {
        if (args.includes(rejected.bundle)) throw new Error("bad signature");
      }),
    ).rejects.toThrow("bad signature");
  }
  const original = await readFile(b.artifact);
  await copyFile(a.artifact, b.artifact);
  await expect(stageBuilds(temp, previous, current, vi.fn())).rejects.toThrow(
    "digest",
  );
  await writeFile(b.artifact, original);
  const proof = await readFile(b.bundle);
  await copyFile(a.bundle, b.bundle);
  await expect(stageBuilds(temp, previous, current, vi.fn())).rejects.toThrow();
  await writeFile(b.bundle, proof);
  await expect(readdir(output)).rejects.toMatchObject({ code: "ENOENT" });

  const receipt = await stageBuilds(temp, previous, current, verify);
  expect(verify.mock.calls).toEqual([[a.args], [b.args]]);
  expect(receipt).toMatchObject({
    sourceRef,
    prerequisitesOnly: true,
    previous: { ...previous, digest: a.digest, name: a.name },
    current: { ...current, digest: b.digest, name: b.name },
  });
  expect((await readdir(output)).sort()).toEqual([
    "PROVENANCE.jsonl",
    "builds.json",
    a.name,
  ]);
  expect(await readFile(join(output, "builds.json"), "utf8")).toBe(
    JSON.stringify(receipt) + "\n",
  );
  expect(await readFile(b.artifact)).toEqual(original);
  expect(await readFile(b.bundle)).toEqual(proof);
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
