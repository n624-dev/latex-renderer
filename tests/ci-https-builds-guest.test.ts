import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { fixture } from "./fixtures/ci-release-artifact.js";
import { stageBuilds } from "../deploy/ci/https-builds.mjs";
import { verifyGuestBuilds } from "../deploy/ci/test-hosts/https-builds-guest.mjs";
import { validationAttestationArgs } from "../deploy/scripts/ci-release-artifact.mjs";
import {
  serverArchive,
  serverDirectory,
} from "../deploy/scripts/release-build-policy.mjs";

const sourceRef = "refs/heads/test/v1.13-hosts";
const repository = "n624-dev/latex-renderer";
const workflowRef =
  repository + "/.github/workflows/server-update-validation.yml@" + sourceRef;
const sha = (bytes: Buffer | string) =>
  "sha256:" + createHash("sha256").update(bytes).digest("hex");
const rc = (n: number) => `1.13.0-rc.${n}`;
const proof = "PROVENANCE.jsonl";

async function transfer() {
  const temp = await mkdtemp(join(tmpdir(), "https-guest-"));
  onTestFinished(() => rm(temp, { recursive: true, force: true }));
  const assets = join(temp, "validation-assets");
  const directory = join(assets, "https-predecessor");
  async function build(
    dir: string,
    runId: number,
    version: string,
    commit: string,
  ) {
    await mkdir(dir);
    const tag = "v" + version;
    const { source, artifact, digest } = await fixture(
      { validationOnly: true },
      { tag, commit },
    );
    const name = serverArchive(version);
    const bundle = JSON.stringify({ commit }) + "\n";
    await copyFile(artifact, join(dir, name));
    await writeFile(join(dir, proof), bundle);
    await writeFile(
      join(dir, "SHA256SUMS"),
      digest.slice(7) + "  " + name + "\n",
    );
    const pin = {
      runId,
      attempt: 2,
      version,
      commit,
      packageDigest: sha(await readFile(join(source, "package.json"))),
    };
    return { pin, tag, name, digest, provenanceDigest: sha(bundle) };
  }
  const a = await build(
    join(temp, "previous-validation"),
    101,
    rc(9),
    "a".repeat(40),
  );
  const b = await build(assets, 102, rc(10), "b".repeat(40));
  const previous = {
    ...a.pin,
    artifactId: 77,
    artifactDigest: sha("transfer"),
  };
  await stageBuilds(temp, previous, b.pin, vi.fn());
  await rename(join(temp, "https-predecessor"), directory);
  const path = join(directory, "builds.json");
  const env = {
    RUNNER_ENVIRONMENT: "github-hosted",
    GITHUB_ACTIONS: "true",
    GITHUB_WORKFLOW_REF: workflowRef,
    GITHUB_RUN_ID: "102",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_SHA: b.pin.commit,
    CI_UPDATE_BASELINE: "transition",
    TRANSITION_BASELINE: "earliest",
    TRANSITION_MODE: "classic",
    TRANSITION_PHASE: "apply",
    INGRESS_REHEARSAL: "true",
    HOSTNAME_ACCEPTANCE: "false",
    CI_ARCHITECTURE: "amd64",
    HOST_LABEL: "debian",
    HTTPS_PREDECESSOR_ID: "78",
    HTTPS_BUILDS_DIGEST: sha(await readFile(path)),
  };
  async function guest() {
    const root = await mkdtemp(join(temp, "stage-"));
    const artifact = join(root, b.name);
    const attestationBundle = join(root, "candidate-attestation.jsonl");
    await copyFile(join(assets, b.name), artifact);
    await copyFile(join(assets, proof), attestationBundle);
    const candidate = {
      artifact,
      attestationBundle,
      sourceRef,
      tag: b.tag,
      commit: b.pin.commit,
      digest: b.digest,
    };
    return { assets, root, env, candidate };
  }
  // Mock only the CLI result. The real frozen verifier checks both tarballs.
  function statement(offline: boolean) {
    const build = offline ? a : b;
    return {
      verificationResult: {
        statement: {
          predicateType: "https://slsa.dev/provenance/v1",
          subject: [
            { name: build.name, digest: { sha256: build.digest.slice(7) } },
          ],
          predicate: {
            runDetails: {
              builder: { id: "https://github.com/" + workflowRef },
              metadata: {
                invocationId: `https://github.com/${repository}/actions/runs/${build.pin.runId}/attempts/2`,
              },
            },
          },
        },
      },
    };
  }
  const verify = vi.fn((_args: string[], offline: boolean) => [
    statement(offline),
  ]);
  async function repin(change: Record<string, unknown>) {
    const receipt = JSON.parse(await readFile(path, "utf8")) as Record<
      string,
      unknown
    >;
    const bytes = JSON.stringify({ ...receipt, ...change }) + "\n";
    await writeFile(path, bytes);
    env.HTTPS_BUILDS_DIGEST = sha(bytes);
  }
  return {
    a,
    b,
    env,
    assets,
    directory,
    path,
    guest,
    statement,
    verify,
    repin,
  };
}

it.each([
  ["pause", "amd64"],
  ["apply", "arm64"],
])("verifies both private copies before %s on %s", async (phase, arch) => {
  const { a, b, guest, verify } = await transfer();
  const options = await guest();
  options.env.TRANSITION_PHASE = phase;
  options.env.CI_ARCHITECTURE = arch;
  const { root, candidate } = options;
  const handoff = await verifyGuestBuilds(options, verify);
  const archive = join(root, "https-predecessor", a.name);
  const bundle = join(root, "https-predecessor", proof);
  expect(verify.mock.calls).toEqual([
    [
      validationAttestationArgs({
        ...candidate,
        bundle: candidate.attestationBundle,
      }),
      false,
    ],
    [
      validationAttestationArgs({
        artifact: archive,
        bundle,
        sourceRef,
        commit: a.pin.commit,
        tag: a.tag,
      }),
      true,
    ],
  ]);
  execFileSync("tar", ["-xzf", candidate.artifact, "-C", root]);
  const target = {
    ...candidate,
    source: join(root, serverDirectory(b.pin.version)),
    version: b.pin.version,
  };
  const pair = await handoff(target);
  expect(pair).toMatchObject({
    previous: {
      artifact: archive,
      attestationBundle: bundle,
      commit: a.pin.commit,
      digest: a.digest,
      provenanceDigest: a.provenanceDigest,
    },
    current: candidate,
    prerequisitesOnly: true,
    published: false,
    qualified: false,
  });
  await expect(handoff({ ...target, source: root })).rejects.toThrow();
  const pkg = await readFile(join(target.source, "package.json"));
  await writeFile(join(target.source, "package.json"), "{}");
  await expect(handoff(target)).rejects.toThrow();
  await writeFile(join(target.source, "package.json"), pkg);
  await copyFile(candidate.artifact, archive);
  await expect(handoff(target)).rejects.toThrow();
});

it("rejects missing workflow pins, wrong cells, runs and B identities before verification", async () => {
  const { guest, verify } = await transfer();
  const options = await guest();
  for (const change of [
    { HTTPS_PREDECESSOR_ID: "" },
    { HTTPS_BUILDS_DIGEST: "" },
    { GITHUB_WORKFLOW_REF: workflowRef.replace("validation", "release") },
    { GITHUB_RUN_ID: "103" },
    { GITHUB_RUN_ATTEMPT: "1" },
    { GITHUB_SHA: "c".repeat(40) },
    { INGRESS_REHEARSAL: "false" },
    { HOSTNAME_ACCEPTANCE: "true" },
    { TRANSITION_BASELINE: "latest" },
    { TRANSITION_PHASE: "recovered" },
    { TRANSITION_MODE: "compact" },
    { HOST_LABEL: "ubuntu" },
    { CI_ARCHITECTURE: "other" },
  ])
    await expect(
      verifyGuestBuilds(
        { ...options, env: { ...options.env, ...change } },
        verify,
      ),
    ).rejects.toThrow();
  for (const change of [
    { sourceRef: "refs/heads/main" },
    { commit: "c".repeat(40) },
    { tag: "v" + rc(11) },
    { digest: sha("other") },
  ]) {
    await expect(
      verifyGuestBuilds(
        { ...options, candidate: { ...options.candidate, ...change } },
        verify,
      ),
    ).rejects.toThrow();
  }
  expect(verify).not.toHaveBeenCalled();
});

it("refuses a substituted receipt and inconsistent or ambiguous pins even under a new receipt digest", async () => {
  const { path, guest, verify, env, a, b } = await transfer();
  const bytes = await readFile(path, "utf8");
  const receipt = JSON.parse(bytes) as { previous: Record<string, unknown> };
  const options = await guest();
  await writeFile(path, bytes.replace(a.pin.commit, "c".repeat(40)));
  await expect(verifyGuestBuilds(options, verify)).rejects.toThrow();
  for (const change of [
    { commit: b.pin.commit },
    { version: b.pin.version },
    { version: rc(11) },
    { runId: b.pin.runId },
    { artifactId: null },
    { provenanceDigest: b.provenanceDigest },
    { digest: b.digest },
    { name: "../" + a.name },
    { tag: b.tag },
    { extra: true },
  ]) {
    const next =
      JSON.stringify({
        ...receipt,
        previous: { ...receipt.previous, ...change },
      }) + "\n";
    env.HTTPS_BUILDS_DIGEST = sha(next);
    await writeFile(path, next);
    await expect(verifyGuestBuilds(options, verify)).rejects.toThrow();
  }
  expect(verify).not.toHaveBeenCalled();
});

it("requires complete, unique, regular inputs and refuses fallback to either archive", async () => {
  const { guest, verify, directory, assets, path, a, b } = await transfer();
  const options = await guest();
  for (const file of [
    path,
    join(directory, proof),
    join(directory, a.name),
    join(assets, b.name),
    join(assets, proof),
    join(assets, "SHA256SUMS"),
  ]) {
    const saved = join(options.root, "saved");
    await rename(file, saved);
    await expect(verifyGuestBuilds(options, verify)).rejects.toThrow();
    await symlink(saved, file);
    await expect(verifyGuestBuilds(options, verify)).rejects.toThrow();
    await rm(file);
    await rename(saved, file);
  }
  for (const file of [
    join(directory, b.name),
    join(assets, a.name),
    join(assets, "other.jsonl"),
  ]) {
    await writeFile(file, "extra");
    await expect(verifyGuestBuilds(options, verify)).rejects.toThrow();
    await rm(file);
  }
  const sums = join(assets, "SHA256SUMS");
  const lines = await readFile(sums, "utf8");
  await writeFile(sums, lines + lines);
  await expect(verifyGuestBuilds(options, verify)).rejects.toThrow();
  await writeFile(sums, lines);
  const bytes = await readFile(path);
  await writeFile(path, Buffer.alloc(4097));
  await expect(verifyGuestBuilds(options, verify)).rejects.toThrow("metadata");
  await writeFile(path, bytes);
  await copyFile(join(assets, b.name), join(directory, a.name));
  await expect(verifyGuestBuilds(options, verify)).rejects.toThrow("digest");
  expect(verify).toHaveBeenCalledTimes(1);
});

it.each([true, false])(
  "rejects a bad signature or wrong signed invocation, builder or subject (A=%s)",
  async (previous) => {
    const { guest, statement } = await transfer();
    for (const fault of [
      "signature",
      "ambiguous",
      "attempt",
      "builder",
      "subject",
    ]) {
      const verify = (_args: string[], offline: boolean) => {
        const result = statement(offline);
        if (offline === previous) {
          const { predicate, subject } = result.verificationResult.statement;
          if (fault === "signature") throw new Error("signature refused");
          if (fault === "ambiguous") return [result, result];
          if (fault === "attempt")
            predicate.runDetails.metadata.invocationId += "1";
          if (fault === "builder") predicate.runDetails.builder.id += "x";
          if (fault === "subject") subject.push(...subject);
        }
        return [result];
      };
      await expect(verifyGuestBuilds(await guest(), verify)).rejects.toThrow();
    }
  },
);

it("binds both package blobs and refuses proof changes before or during verification", async () => {
  const { guest, verify, repin, path, directory, assets, statement } =
    await transfer();
  const receipt = JSON.parse(await readFile(path, "utf8")) as Record<
    "previous" | "current",
    Record<string, unknown>
  >;
  for (const key of ["previous", "current"] as const) {
    await repin({
      ...receipt,
      [key]: { ...receipt[key], packageDigest: sha("other package") },
    });
    await expect(verifyGuestBuilds(await guest(), verify)).rejects.toThrow();
  }
  await repin(receipt);
  const options = await guest();
  await expect(
    verifyGuestBuilds(options, async (_args: string[], offline: boolean) => {
      if (offline) await writeFile(options.candidate.attestationBundle, "{}");
      return [statement(offline)];
    }),
  ).rejects.toThrow();
  for (const dir of [directory, assets]) {
    const file = join(dir, proof);
    const original = await readFile(file);
    for (const bytes of ["{}", "{}\n{}\n"]) {
      await writeFile(file, bytes);
      await expect(verifyGuestBuilds(await guest(), verify)).rejects.toThrow();
    }
    await writeFile(file, original);
  }
});

it("refuses a release manifest even with a matching SHA and successful signature", async () => {
  const { a, guest, repin, path, directory, statement } = await transfer();
  const { artifact, digest } = await fixture(
    {},
    { tag: a.tag, commit: a.pin.commit },
  );
  const receipt = JSON.parse(await readFile(path, "utf8")) as {
    previous: Record<string, unknown>;
  };
  await copyFile(artifact, join(directory, a.name));
  await repin({ previous: { ...receipt.previous, digest } });
  a.digest = digest;
  await expect(
    verifyGuestBuilds(await guest(), (_args: string[], offline: boolean) => [
      statement(offline),
    ]),
  ).rejects.toThrow("metadata");
});
