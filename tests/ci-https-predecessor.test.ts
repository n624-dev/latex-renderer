import { execFileSync } from "node:child_process";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { sha256 } from "../deploy/ci/test-hosts/https-pair.mjs";
import { withStagedPredecessor } from "../deploy/ci/test-hosts/https-predecessor.mjs";
import {
  serverArchive,
  serverDirectory,
} from "../deploy/scripts/release-build-policy.mjs";
import { updaterEnvelope } from "../deploy/scripts/updater-slots.mjs";

const ref = "refs/heads/test/v1.13-hosts";
const digest = (bytes: string | Buffer) => "sha256:" + sha256(bytes);

// Exercise the finalizer's private file contract offline. No branch verifier,
// signing credentials, real installation or installed transport is involved.
async function fixture(fault = "") {
  const root = await mkdtemp(join(tmpdir(), "serving-predecessor-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "https-predecessor");
  await mkdir(directory, { mode: 0o700 });
  async function build(a: boolean) {
    const version = [1, 13, 0].join(".") + (a ? "-rc.901" : "-rc.902");
    const commit = (a ? "a" : "b").repeat(40);
    const source = join(root, serverDirectory(version));
    await mkdir(join(source, "deploy/scripts"), { recursive: true });
    const pkg = { version, packageManager: "pnpm@10.0.0" };
    const bytes = JSON.stringify(pkg) + "\n";
    await writeFile(join(source, "package.json"), bytes, { mode: 0o644 });
    const buildReceiptTransitionVersion = [1, 7, 3].join(".");
    const floor = a && fault === "historical floor" ? "1.8.0" : "1.1.0";
    await writeFile(
      join(source, "deploy/release-policy.json"),
      JSON.stringify({
        schemaVersion: 1,
        buildReceiptTransitionVersion,
        minimumSourceVersion: floor,
        rollbackCompatible: a && fault === "bundled policy",
      }),
    );
    const manifest = {
      schemaVersion: 1,
      repository: "n624-dev/latex-renderer",
      provenance: "github-artifact-attestation",
      ...pkg,
      tag: "v" + version,
      commit,
      validationOnly: true,
      validatedCandidateTag: null,
      requiredNodeMajor: 24,
      rollbackCompatible: false,
      buildReceiptTransitionVersion,
      minimumApplicationVersion: floor,
      ...(a && fault === "commit" && { commit: "c".repeat(40) }),
      ...(a && fault === "validation" && { validationOnly: false }),
      ...(a && fault === "manager" && { packageManager: "pnpm@9.0.0" }),
      ...(!a && fault === "policy" && { rollbackCompatible: true }),
      ...(!a && fault === "floor" && { minimumApplicationVersion: "2.0.0" }),
    };
    await writeFile(
      join(source, ".latex-renderer-release.json"),
      JSON.stringify(manifest),
    );
    const scripts = [
      "update-manager",
      "update-manager-helper",
      "updater-slot-entry",
    ].map((name) => "deploy/scripts/" + name + ".mjs");
    for (const path of scripts)
      await writeFile(
        join(source, path),
        'throw new Error("must never execute");\n',
      );
    await writeFile(
      join(source, "deploy/updater-files.json"),
      JSON.stringify(["package.json", ...scripts]),
    );
    const envelope = await updaterEnvelope(source, { version, commit });
    await writeFile(
      join(source, ".latex-renderer-updater.json"),
      JSON.stringify(envelope) + "\n",
    );
    if (a && fault === "envelope")
      await writeFile(
        join(source, "deploy/scripts/update-manager.mjs"),
        "changed",
      );
    if (a && fault === "link")
      await symlink("package.json", join(source, "alias"));

    const artifact = join(a ? directory : root, serverArchive(version));
    const attestationBundle = a
      ? join(directory, "PROVENANCE.jsonl")
      : join(root, "candidate-attestation.jsonl");
    const proof = JSON.stringify({ commit }) + "\n";
    await writeFile(attestationBundle, proof, { mode: 0o600 });
    execFileSync(
      "tar",
      ["-czf", artifact, "-C", root, serverDirectory(version)],
      { stdio: "ignore" },
    );
    await chmod(artifact, 0o600);
    if (a) await rm(source, { recursive: true });
    return Object.freeze({
      version,
      tag: "v" + version,
      commit,
      artifact,
      attestationBundle,
      sourceRef: ref,
      digest: digest(await readFile(artifact)),
      provenanceDigest: digest(proof),
      packageDigest: digest(bytes),
    });
  }
  const previous = await build(true);
  const current = await build(false);
  const {
    version,
    tag,
    commit,
    artifact,
    attestationBundle,
    sourceRef,
    digest: archive,
  } = current;
  const target = {
    version,
    tag,
    commit,
    artifact,
    attestationBundle,
    sourceRef,
    digest: archive,
    source: join(root, serverDirectory(version)),
  };
  const httpsBuilds = Object.freeze({
    previous,
    current,
    prerequisitesOnly: true,
    published: false,
    qualified: false,
  });
  const remaining = async () => (await readdir(root)).sort();
  const before = await remaining();
  const maintenance = {
    pause: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  };
  return {
    root,
    target,
    httpsBuilds,
    previous,
    current,
    maintenance,
    clean: async () => expect(await remaining()).toEqual(before),
  };
}

it("hands off only the real A tree, pins its slot and removes just the private extraction", async () => {
  const f = await fixture();
  const original = await readFile(f.current.artifact);
  const use = vi.fn(
    async (a: { source: string }, slot: string, selection: string) => {
      expect(f.maintenance.pause).toHaveBeenCalledTimes(2);
      expect(selection).toBe("selection");
      expect(a).toEqual({ ...f.previous, source: a.source });
      expect(a.source).not.toBe(f.target.source);
      expect(slot).toBe(
        sha256(await readFile(join(a.source, ".latex-renderer-updater.json"))),
      );
      expect(digest(await readFile(join(a.source, "package.json")))).toBe(
        f.previous.packageDigest,
      );
    },
  );
  const install = vi.fn((a: { source: string }) => {
    expect(f.maintenance.pause).toHaveBeenCalledTimes(1);
    expect(a).toMatchObject(f.previous);
    return "selection";
  });
  await withStagedPredecessor(f, install, use);
  expect(f.maintenance.pause).toHaveBeenCalledTimes(2);
  expect(use.mock.calls[0]?.[0]).toBe(install.mock.calls[0]?.[0]);
  expect(use).toHaveBeenCalledOnce();
  await f.clean();
  expect(await readFile(f.current.artifact)).toEqual(original);
  expect(digest(await readFile(f.previous.artifact))).toBe(f.previous.digest);
  await expect(
    withStagedPredecessor(
      f,
      () => {
        throw new Error("interrupted");
      },
      use,
    ),
  ).rejects.toThrow("interrupted");
  expect(f.maintenance.pause).toHaveBeenCalledTimes(4);
  expect(use).toHaveBeenCalledOnce();
  await f.clean();
});

it("withholds evidence on a failed maintenance drain or late proof change", async () => {
  const f = await fixture();
  const install = vi.fn();
  const inspect = vi.fn();
  f.maintenance.pause
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("busy"));
  await expect(withStagedPredecessor(f, install, inspect)).rejects.toThrow(
    "busy",
  );
  expect(inspect).not.toHaveBeenCalled();
  await f.clean();
  await expect(
    withStagedPredecessor(f, install, () =>
      writeFile(f.current.attestationBundle, "changed"),
    ),
  ).rejects.toThrow();
  await f.clean();
});

it("rejects changes to the extracted tree during the first drain before installation", async () => {
  const f = await fixture();
  const use = vi.fn();
  f.maintenance.pause.mockImplementationOnce(async () => {
    const work = (await readdir(f.root)).find((name) =>
      name.startsWith("serving-a-"),
    );
    if (!work) throw new Error("Missing extraction");
    await writeFile(
      join(f.root, work, serverDirectory(f.previous.version), "package.json"),
      "changed",
    );
  });
  await expect(withStagedPredecessor(f, use, use)).rejects.toThrow();
  expect(f.maintenance.pause).toHaveBeenCalledOnce();
  expect(use).not.toHaveBeenCalled();
  await f.clean();
});

it("rejects receipt substitutes, swapped identities and unbound paths before use", async () => {
  const f = await fixture();
  const { previous: a, current: b } = f;
  const use = vi.fn();
  await expect(
    withStagedPredecessor(
      { ...f, httpsBuilds: { ...f.httpsBuilds } },
      use,
      use,
    ),
  ).rejects.toThrow();
  for (const change of [
    { qualified: true },
    { published: true },
    { prerequisitesOnly: false },
    { previous: b, current: a },
    ...[
      { commit: b.commit },
      { sourceRef: "refs/heads/other" },
      { artifact: b.artifact },
      { attestationBundle: b.attestationBundle },
      { packageDigest: digest("other") },
      { digest: b.digest },
      { tag: b.tag },
      { source: f.target.source },
    ].map((change) => ({ previous: Object.freeze({ ...a, ...change }) })),
  ]) {
    await expect(
      withStagedPredecessor(
        { ...f, httpsBuilds: Object.freeze({ ...f.httpsBuilds, ...change }) },
        use,
        use,
      ),
    ).rejects.toThrow();
  }
  await expect(
    withStagedPredecessor(
      { ...f, target: { ...f.target, digest: a.digest } },
      use,
      use,
    ),
  ).rejects.toThrow();
  expect(use).not.toHaveBeenCalled();
  await f.clean();
});

it.each([
  "commit",
  "validation",
  "manager",
  "bundled policy",
  "historical floor",
  "policy",
  "floor",
  "envelope",
  "link",
])(
  "rejects a pinned archive with invalid %s and cleans the stage",
  async (fault) => {
    const f = await fixture(fault);
    const use = vi.fn();
    await expect(withStagedPredecessor(f, use, use)).rejects.toThrow();
    expect(use).not.toHaveBeenCalled();
    await f.clean();
  },
);

it.each([
  "archive",
  "proof",
  "B proof",
  "B package",
  "hard link",
  "writable",
  "symlink",
])("refuses %s drift before extraction", async (fault) => {
  const f = await fixture();
  const file = f.previous.artifact;
  if (fault === "hard link") await link(file, file + ".alias");
  else if (fault === "symlink") {
    await rm(file);
    await symlink(f.current.artifact, file);
  } else if (fault === "writable") await chmod(file, 0o666);
  else
    await writeFile(
      fault === "proof"
        ? f.previous.attestationBundle
        : fault === "B proof"
          ? f.current.attestationBundle
          : fault === "B package"
            ? join(f.target.source, "package.json")
            : file,
      "changed",
    );
  const use = vi.fn();
  await expect(withStagedPredecessor(f, use, use)).rejects.toThrow();
  expect(use).not.toHaveBeenCalled();
  await f.clean();
});

it.each(["staged tree", "private proof", "B archive"])(
  "does not return evidence after a change to %s during use",
  async (fault) => {
    const f = await fixture();
    const inspect = vi.fn();
    await expect(
      withStagedPredecessor(
        f,
        async (a: { source: string }) => {
          const path =
            fault === "staged tree"
              ? join(a.source, "package.json")
              : fault === "private proof"
                ? f.previous.attestationBundle
                : f.current.artifact;
          await writeFile(path, "changed");
        },
        inspect,
      ),
    ).rejects.toThrow();
    expect(inspect).not.toHaveBeenCalled();
    await f.clean();
  },
);
