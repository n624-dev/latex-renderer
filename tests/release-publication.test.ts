import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  chmod,
  lstat,
  link,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readlink,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  publishRelease,
  collectReleasePublications,
  assertRollbackPublication,
  verifyPublishedRelease,
} from "../deploy/scripts/release-publication.mjs";
import {
  assertTrustedBuild,
  recordTrustedBuild,
} from "../deploy/scripts/release-assembly.mjs";

import { publishRollbackFixture } from "../deploy/ci/application-rollback.mjs";
import { updaterEnvelope } from "../deploy/scripts/updater-slots.mjs";
import { githubCliEnvironment } from "../deploy/scripts/github-cli.mjs";
import { defined } from "./helpers/assert-defined.js";

const roots: string[] = [];
// Fixture identities must not become the application's active RC on a bump.
const fixtureVersion = "7.8.9";
const fixturePackage = JSON.stringify({ version: fixtureVersion }) + "\n";
it.skipIf(process.platform !== "linux")(
  "bounds interrupted publications by count and age under the same publication lock",
  async () => {
    const f = await fixture();
    for (let n = 0; n < 4; n++)
      await expect(
        publishRelease({
          ...f,
          releaseId: `fixture-${n}`,
          copy: () => Promise.reject(new Error("interrupted")),
        }),
      ).rejects.toThrow("interrupted");
    const options = {
      releasesRoot: f.releasesRoot,
      journalRoot: f.journalRoot,
    };
    await collectReleasePublications(options);
    expect(
      (await readdir(f.releasesRoot)).filter((n) => n.startsWith(".pending-")),
    ).toHaveLength(2);
    const residue = join(f.journalRoot, "fixture.json.next");
    await writeFile(residue, "unfinished", { mode: 0o600 });
    const files = await readdir(f.journalRoot);
    const stages = await readdir(f.releasesRoot);
    let admitted = false;
    await expect(
      collectReleasePublications({
        ...options,
        now: Date.now() + 25 * 3600_000,
        beforeCollection: () => {
          if (admitted) return Promise.reject(new Error("late conflict"));
          admitted = true;
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow("late conflict");
    expect(await readdir(f.journalRoot)).toEqual(files);
    expect(await readdir(f.releasesRoot)).toEqual(stages);
    expect(await readFile(residue, "utf8")).toBe("unfinished");
    expect(
      await collectReleasePublications({
        ...options,
        now: Date.now() + 25 * 3600_000,
      }),
    ).toBe(2);
    expect(await readdir(f.releasesRoot)).toEqual([]);
    expect(await readdir(f.journalRoot)).toEqual(["publication.lock"]);
  },
);
it.skipIf(process.platform !== "linux")(
  "does not collect a publication while its copy is running",
  async () => {
    const f = await fixture();
    let ready!: () => void, finish!: () => void;
    const started = new Promise<void>((resolve) => {
        ready = resolve;
      }),
      gate = new Promise<void>((resolve) => {
        finish = resolve;
      });
    const publication = publishRelease({
      ...f,
      copy: async () => {
        ready();
        await gate;
        throw new Error("fixture end");
      },
    });
    const expected = expect(publication).rejects.toThrow("fixture end");
    await started;
    try {
      await expect(
        collectReleasePublications({
          releasesRoot: f.releasesRoot,
          journalRoot: f.journalRoot,
          now: Date.now() + 25 * 3600_000,
        }),
      ).rejects.toMatchObject({ code: "MUTATION_LOCK_BUSY" });
    } finally {
      finish();
      await expected;
    }
  },
);
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "publication-fixture-"));
  roots.push(root);
  const source = join(root, "source"),
    releasesRoot = join(root, "releases"),
    journalRoot = join(root, "journals");
  await mkdir(source, { mode: 0o755 });
  await mkdir(releasesRoot, { mode: 0o755 });
  await mkdir(join(source, "bin"));
  await writeFile(join(source, "package.json"), fixturePackage);
  await writeFile(join(source, "bin", "run"), "#!/bin/sh\nexit 0\n", {
    mode: 0o755,
  });
  await symlink("bin/run", join(source, "native"));
  return {
    source,
    releasesRoot,
    journalRoot,
    releaseId: `v${fixtureVersion}-aaaaaaaaaaaa`,
  };
}
it.skipIf(process.platform !== "linux")(
  "retries the same immutable source after gh creates changing state outside the assembly",
  async () => {
    const f = await fixture();
    const state = join(f.source, "..", "gh-private");
    await mkdir(state, { recursive: true, mode: 0o700 });
    for (let n = 0; n < 2; n++) {
      const env = await githubCliEnvironment(state);
      execFileSync(
        process.execPath,
        [
          "-e",
          "const fs=require('node:fs'),p=require('node:path');fs.mkdirSync(p.join(process.env.XDG_STATE_HOME,'gh'),{recursive:true});fs.writeFileSync(p.join(process.env.XDG_STATE_HOME,'gh/device-id'),require('node:crypto').randomUUID());",
        ],
        { env, cwd: f.source, timeout: 5000 },
      );
      const published = await publishRelease({ ...f, copy });
      expect(published.reused).toBe(n === 1);
    }
    await mkdir(join(f.source, ".local/state/gh"), { recursive: true });
    await writeFile(
      join(f.source, ".local/state/gh/device-id"),
      "unexpected state",
    );
    await expect(publishRelease({ ...f, copy })).rejects.toThrow(
      "identity differs",
    );
  },
);
const copy = async (source: string, destination: string) => {
  await cp(source, destination, {
    recursive: true,
    dereference: false,
    verbatimSymlinks: true,
  });
};
// A copy stopped after creating a link, before the entry that link names.
const interruptedLinkCopy = async (_source: string, destination: string) => {
  await symlink("bin/run", join(destination, "native"));
  throw new Error("interrupted");
};
const pending = async (root: string) =>
  (await readdir(root)).filter((x) => x.startsWith(".pending-"));

async function verifiedFixture() {
  const f = await fixture(),
    commit = "a".repeat(40),
    driver = "deploy/scripts/deploy-production-release.sh";
  await mkdir(join(f.source, "deploy", "scripts"), { recursive: true });
  const bytes = Buffer.from("#!/bin/sh\n# original signed driver\n");
  await writeFile(join(f.source, driver), bytes);
  const identity = { schemaVersion: 1, version: fixtureVersion, commit };
  await writeFile(
    join(f.source, ".latex-renderer-release.json"),
    JSON.stringify({
      ...identity,
      tag: `v${fixtureVersion}`,
      repository: "n624-dev/latex-renderer",
    }),
  );
  await writeFile(
    join(f.source, ".latex-renderer-updater.json"),
    JSON.stringify({
      ...identity,
      files: {
        [driver]: {
          bytes: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      },
    }),
  );
  await mkdir(join(f.source, "client-dist"));
  await writeFile(
    join(f.source, "client-dist", "signed.mcpb"),
    "first build signature",
  );
  return f;
}

describe.skipIf(process.platform !== "linux")(
  "atomic release publication",
  () => {
    it("keeps shared code private when reusing a release without the inspection worker", async () => {
      const f = await verifiedFixture();
      const shared = "packages/shared/dist/source-path.js";
      await mkdir(dirname(join(f.source, shared)), { recursive: true });
      await writeFile(join(f.source, shared), "shared");
      await publishRelease(f);
      const target = join(f.releasesRoot, f.releaseId);
      expect((await publishRelease(f)).reused).toBe(true);
      await verifyPublishedRelease(target, f.releaseId);
      expect((await lstat(join(target, shared))).mode & 0o777).toBe(0o640);
    });
    it("rejects an inspection bind that links to another release file", async () => {
      const f = await fixture();
      const worker = join(
        f.source,
        "apps/renderer-worker/dist/font-inspection.js",
      );
      const inspector = join(
        f.source,
        "packages/renderer-core/dist/font-inspector.js",
      );
      await mkdir(dirname(worker), { recursive: true });
      await mkdir(dirname(inspector), { recursive: true });
      await writeFile(worker, "worker");
      await symlink("../../../package.json", inspector);
      await expect(publishRelease(f)).rejects.toThrow(
        "unsafe inspection module: packages/renderer-core/dist/font-inspector.js",
      );
      expect(await readdir(f.releasesRoot)).not.toContain(f.releaseId);
    });
    it("publishes compatible rollback copies while preserving the original release", async () => {
      const f = await verifiedFixture();
      const installer = "deploy/scripts/install-updater.mjs";
      const unit = "deploy/systemd/latex-renderer-update-manager.service";
      const policy = "deploy/release-policy.json";
      const manifest = ".latex-renderer-release.json";
      const read = async (
        root: string,
        name: string,
      ): Promise<Record<string, unknown>> =>
        JSON.parse(await readFile(join(root, name), "utf8")) as Record<
          string,
          unknown
        >;
      const baselineRoot = join(dirname(f.source), "baseline");
      for (const path of [installer, unit]) {
        for (const root of [baselineRoot, f.source]) {
          await mkdir(dirname(join(root, path)), { recursive: true });
          await writeFile(join(root, path), basename(root));
        }
      }
      const original = {
        ...(await read(f.source, manifest)),
        rollbackCompatible: false,
      };
      await writeFile(join(f.source, manifest), JSON.stringify(original));
      await writeFile(
        join(f.source, policy),
        JSON.stringify({ rollbackCompatible: false }),
      );
      await writeFile(
        join(f.source, "deploy/updater-files.json"),
        JSON.stringify([
          installer,
          "deploy/scripts/deploy-production-release.sh",
        ]),
      );
      await recordTrustedBuild(f.source, {
        archiveSha256: "a".repeat(64),
        buildOutputTreeSha256: "b".repeat(64),
        signerSha256: null,
      });
      await publishRelease(f);
      const publishedRoot = join(f.releasesRoot, f.releaseId);
      const options = {
        publishedRoot,
        journalRoot: f.journalRoot,
        candidate: resolve("."),
        root: dirname(f.source),
      };
      const from = await publishRollbackFixture(options);
      const target = await publishRollbackFixture({ ...options, baselineRoot });
      expect(from).not.toBe(target);
      for (const root of [from, target]) {
        const id = basename(root);
        const metadata = await read(root, manifest);
        expect(metadata.rollbackCompatible).toBe(true);
        expect((await read(root, policy)).rollbackCompatible).toBe(true);
        for (const path of [installer, unit])
          expect(await readFile(join(root, path), "utf8")).toBe(
            root === from ? "source" : "baseline",
          );
        expect(await read(root, ".latex-renderer-updater.json")).toEqual(
          await updaterEnvelope(root, {
            version: fixtureVersion,
            commit: String(metadata.commit),
          }),
        );
        await assertRollbackPublication(root, id, process.getuid?.());
        await assertTrustedBuild(root, id);
        await verifyPublishedRelease(root, id);
      }
      expect(await read(publishedRoot, manifest)).toEqual(original);
      await verifyPublishedRelease(publishedRoot, f.releaseId);
    });
    it("offers rollback only for publications with the matching build receipt", async () => {
      const f = await verifiedFixture();
      await publishRelease(f);
      const target = join(f.releasesRoot, f.releaseId);
      const uid = process.getuid?.();
      await expect(
        assertRollbackPublication(target, f.releaseId, uid),
      ).rejects.toThrow("lacks a build receipt");
      const built = await verifiedFixture();
      await recordTrustedBuild(built.source, {
        archiveSha256: "a".repeat(64),
        buildOutputTreeSha256: "b".repeat(64),
        signerSha256: null,
      });
      await publishRelease(built);
      await expect(
        assertRollbackPublication(
          join(built.releasesRoot, built.releaseId),
          built.releaseId,
          uid,
        ),
      ).resolves.toBeUndefined();
    });
    it("binds the private build to its source and checks installed bytes before reuse", async () => {
      const f = await verifiedFixture();
      await expect(assertTrustedBuild(f.source, f.releaseId)).rejects.toThrow(
        "lacks a build receipt",
      );
      const proof = {
        archiveSha256: "a".repeat(64),
        buildOutputTreeSha256: "b".repeat(64),
        signerSha256: null,
      };
      await recordTrustedBuild(f.source, proof);
      await assertTrustedBuild(f.source, f.releaseId);
      await expect(
        assertTrustedBuild(f.source, `v${fixtureVersion}-bbbbbbbbbbbb`),
      ).rejects.toThrow("does not match the release source");
      await expect(recordTrustedBuild(f.source, proof)).rejects.toMatchObject({
        code: "EEXIST",
      });
      const manifestPath = join(f.source, ".latex-renderer-release.json");
      const manifest = await readFile(manifestPath, "utf8");
      await writeFile(manifestPath, `${manifest}\n`);
      await expect(assertTrustedBuild(f.source, f.releaseId)).rejects.toThrow(
        "does not match the release source",
      );
      await writeFile(manifestPath, manifest);
      await publishRelease({ ...f, copy });
      const installed = join(f.releasesRoot, f.releaseId);
      await assertTrustedBuild(installed, f.releaseId);
      await verifyPublishedRelease(installed, f.releaseId);
      await writeFile(
        join(installed, "client-dist", "signed.mcpb"),
        "changed archive bytes",
      );
      await expect(assertTrustedBuild(installed, f.releaseId)).rejects.toThrow(
        "recorded build tree",
      );
      await expect(
        verifyPublishedRelease(installed, f.releaseId),
      ).rejects.toThrow("contents differ from the recorded build");
    });
    it("rejects shared copied inodes before changing source permissions", async () => {
      const f = await fixture(),
        file = join(f.source, "package.json"),
        before = await lstat(file);
      await expect(
        publishRelease({
          ...f,
          copy: async (_s, d) => {
            await link(file, join(d, "package.json"));
          },
        }),
      ).rejects.toThrow("Shared release copy inode");
      expect((await lstat(file)).mode).toBe(before.mode);
      expect(await readFile(file, "utf8")).toContain(fixtureVersion);
    });
    it("refuses an external lock symlink without touching the other file", async () => {
      const f = await fixture();
      await mkdir(f.journalRoot, { mode: 0o700 });
      const outside = join(f.source, "package.json");
      await symlink(outside, join(f.journalRoot, "publication.lock"));
      await expect(publishRelease(f)).rejects.toThrow(
        "Unsafe release publication lock",
      );
      expect(await readFile(outside, "utf8")).toContain(fixtureVersion);
    });
    it("refuses source symlinks outside the payload and validates excluded stage leftovers before recovery", async () => {
      const f = await fixture();
      await symlink(f.releasesRoot, join(f.source, "outside"));
      await expect(publishRelease(f)).rejects.toThrow(
        "External release symlink",
      );
      await rm(join(f.source, "outside"));
      await expect(
        publishRelease({ ...f, copy: () => Promise.reject(new Error("stop")) }),
      ).rejects.toThrow("stop");
      const journal = JSON.parse(
        await readFile(join(f.journalRoot, `${f.releaseId}.json`), "utf8"),
      ) as { stage: string };
      await symlink(f.source, join(f.releasesRoot, journal.stage, ".git"));
      await expect(publishRelease(f)).rejects.toThrow(
        "External release symlink",
      );
    });
    it("reuses verified source after a different CMS build while detecting control and installed tampering", async () => {
      const f = await verifiedFixture();
      await publishRelease(f);
      await writeFile(
        join(f.source, "client-dist", "signed.mcpb"),
        "another build signature",
      );
      expect((await publishRelease(f)).reused).toBe(true);
      expect(
        await readFile(
          join(f.releasesRoot, f.releaseId, "client-dist", "signed.mcpb"),
          "utf8",
        ),
      ).toBe("first build signature");
      await writeFile(
        join(f.source, "package.json"),
        "modified control source",
      );
      await expect(publishRelease(f)).rejects.toThrow("identity differs");
      await writeFile(join(f.source, "package.json"), fixturePackage);
      await writeFile(
        join(f.releasesRoot, f.releaseId, "client-dist", "signed.mcpb"),
        "tampered installed build",
      );
      await expect(publishRelease(f)).rejects.toThrow("contents differ");
    });
    it("restarts an interrupted publication with regenerated derived output", async () => {
      const f = await verifiedFixture();
      await expect(
        publishRelease({
          ...f,
          checkpoint: (p) =>
            p === "copy-durable"
              ? Promise.reject(new Error("interrupted"))
              : Promise.resolve(),
        }),
      ).rejects.toThrow("interrupted");
      await writeFile(
        join(f.source, "client-dist", "signed.mcpb"),
        "rebuilt signature",
      );
      expect((await publishRelease(f)).reused).toBe(false);
      expect(
        await readFile(
          join(f.releasesRoot, f.releaseId, "client-dist", "signed.mcpb"),
          "utf8",
        ),
      ).toBe("rebuilt signature");
    });
    it("preserves the immutable tree when rollback uses the verified running Updater driver", async () => {
      const f = await verifiedFixture();
      await publishRelease(f);
      const driver = "deploy/scripts/deploy-production-release.sh";
      await writeFile(
        join(f.source, driver),
        "# current signed updater driver used only to run rollback\n",
      );
      expect((await publishRelease(f)).reused).toBe(true);
      expect(
        await readFile(join(f.releasesRoot, f.releaseId, driver), "utf8"),
      ).toContain("original signed driver");
    });
    it("reuses a legacy complete release for locked rollback without overwriting its original driver", async () => {
      const f = await verifiedFixture();
      await publishRelease(f);
      const target = join(f.releasesRoot, f.releaseId),
        marker = join(target, ".host-prepare-source-complete");
      await writeFile(marker, "");
      const before = await lstat(target);
      await writeFile(
        join(f.source, "deploy/scripts/deploy-production-release.sh"),
        "# trusted running updater driver\n",
      );
      expect((await publishRelease(f)).reused).toBe(true);
      expect((await lstat(target)).ino).toBe(before.ino);
      expect(
        await readFile(
          join(target, "deploy/scripts/deploy-production-release.sh"),
          "utf8",
        ),
      ).toContain("original signed driver");
    });
    it("uses the native copy and publishes a fully checked, normalized payload, reusing it without writes", async () => {
      const f = await fixture();
      await mkdir(join(f.source, ".git"));
      await writeFile(join(f.source, ".git", "ignored"), "git");
      await mkdir(join(f.source, ".deployment-tooling"));
      await writeFile(join(f.source, ".deployment-tooling", "ignored"), "tool");
      expect(await publishRelease(f)).toEqual({
        releaseId: f.releaseId,
        reused: false,
      });
      const target = join(f.releasesRoot, f.releaseId),
        before = await lstat(target);
      const marker = JSON.parse(
        await readFile(join(target, ".host-prepare-source-complete"), "utf8"),
      ) as { treeHash: string };
      expect(marker).toMatchObject({ format: 1, releaseId: f.releaseId });
      expect(marker.treeHash).toMatch(/^[a-f0-9]{64}$/);
      expect((await lstat(join(target, "package.json"))).mode & 0o777).toBe(
        0o640,
      );
      expect((await lstat(join(target, "bin", "run"))).mode & 0o777).toBe(
        0o750,
      );
      expect(await readdir(target)).not.toContain(".git");
      expect(await readdir(target)).not.toContain(".deployment-tooling");
      expect(await publishRelease(f)).toEqual({
        releaseId: f.releaseId,
        reused: true,
      });
      expect((await lstat(target)).ino).toBe(before.ino);
      expect((await lstat(target)).mtimeMs).toBe(before.mtimeMs);
      expect(await pending(f.releasesRoot)).toEqual([]);
    });
    it.each(["ENOSPC", "EIO"])(
      "retries the same immutable release after a partial %s without publishing incomplete data",
      async (code) => {
        const f = await fixture(),
          old = join(f.releasesRoot, "old-good");
        await mkdir(old);
        await writeFile(join(old, "kept"), "old");
        await expect(
          publishRelease({
            ...f,
            copy: async (_s, destination) => {
              await writeFile(join(destination, "partial"), "partial");
              throw Object.assign(new Error(code), { code });
            },
          }),
        ).rejects.toMatchObject({ code });
        expect(await readdir(f.releasesRoot)).not.toContain(f.releaseId);
        expect(await pending(f.releasesRoot)).toHaveLength(1);
        expect((await publishRelease({ ...f, copy })).reused).toBe(false);
        expect(await readFile(join(old, "kept"), "utf8")).toBe("old");
        expect(await pending(f.releasesRoot)).toEqual([]);
      },
    );
    it.each(["journal-durable", "copy-durable", "published"] as const)(
      "recovers interruption at %s",
      async (phase) => {
        const f = await fixture();
        await expect(
          publishRelease({
            ...f,
            copy,
            checkpoint: (p) =>
              p === phase
                ? Promise.reject(new Error("interrupted"))
                : Promise.resolve(),
          }),
        ).rejects.toThrow("interrupted");
        const result = await publishRelease({ ...f, copy });
        expect(result.reused).toBe(phase === "published");
        expect(await pending(f.releasesRoot)).toEqual([]);
        expect(
          (await readdir(f.journalRoot)).filter((x) => x.endsWith(".json")),
        ).toEqual([]);
      },
    );
    it("recovers an actual SIGKILL after durable copy with the kernel lock released", async () => {
      const f = await fixture();
      const script = `import {publishRelease} from ${JSON.stringify(resolve("deploy/scripts/release-publication.mjs"))};await publishRelease({...${JSON.stringify(f)},checkpoint:async phase=>{if(phase==='copy-durable')process.kill(process.pid,'SIGKILL');}});`;
      const child = spawn(
        process.execPath,
        ["--input-type=module", "-e", script],
        { stdio: "ignore" },
      );
      const signal = await new Promise((resolvePromise) =>
        child.once("close", (_code, s) => resolvePromise(s)),
      );
      expect(signal).toBe("SIGKILL");
      const deadline = Date.now() + 2000;
      for (;;) {
        try {
          await publishRelease({ ...f, copy });
          break;
        } catch (error) {
          if (
            !(
              error instanceof Error &&
              "code" in error &&
              error.code === "MUTATION_LOCK_BUSY"
            ) ||
            Date.now() >= deadline
          )
            throw error;
          await delay(20);
        }
      }
      expect(await pending(f.releasesRoot)).toEqual([]);
    });
    it("rejects concurrent publication while the first copy is active", async () => {
      const f = await fixture();
      let copied = () => {},
        release = () => {};
      const entered = new Promise<void>((r) => {
          copied = r;
        }),
        gate = new Promise<void>((r) => {
          release = r;
        });
      const first = publishRelease({
        ...f,
        copy: async (s, d) => {
          copied();
          await gate;
          await copy(s, d);
        },
      });
      await Promise.race([entered, first]);
      try {
        await expect(publishRelease({ ...f, copy })).rejects.toMatchObject({
          code: "MUTATION_LOCK_BUSY",
        });
      } finally {
        release();
        await first;
      }
    });
    it("never overwrites a completed release with different bytes or trusts a marker alone", async () => {
      const f = await fixture();
      await publishRelease({ ...f, copy });
      const target = join(f.releasesRoot, f.releaseId);
      await writeFile(join(f.source, "package.json"), "different");
      await expect(publishRelease({ ...f, copy })).rejects.toThrow(
        "identity differs",
      );
      expect(await readFile(join(target, "package.json"), "utf8")).toContain(
        fixtureVersion,
      );
      await writeFile(join(f.source, "package.json"), fixturePackage);
      await writeFile(join(target, "package.json"), "tampered");
      await expect(publishRelease({ ...f, copy })).rejects.toThrow(
        "contents differ",
      );
    });
    it("allows an old empty completion marker only after full source verification", async () => {
      const f = await fixture();
      await publishRelease({ ...f, copy });
      await writeFile(
        join(f.releasesRoot, f.releaseId, ".host-prepare-source-complete"),
        "",
      );
      expect((await publishRelease({ ...f, copy })).reused).toBe(true);
    });
    it("refuses unknown legacy partial directories, target links and traversal", async () => {
      const f = await fixture(),
        target = join(f.releasesRoot, f.releaseId);
      await mkdir(target, { mode: 0o755 });
      await writeFile(join(target, "unknown"), "keep");
      await expect(publishRelease({ ...f, copy })).rejects.toThrow(
        "incomplete or unrecognized",
      );
      expect(await readFile(join(target, "unknown"), "utf8")).toBe("keep");
      await expect(
        publishRelease({ ...f, releaseId: "../outside", copy }),
      ).rejects.toThrow("identifier");
      const other = { ...f, releaseId: "link-target" };
      await symlink(f.source, join(f.releasesRoot, other.releaseId));
      await expect(publishRelease({ ...other, copy })).rejects.toThrow(
        "Unsafe",
      );
    });
    it("refuses corrupted, writable, mismatched journals and modified pending links without deleting outside data", async () => {
      const f = await fixture();
      await expect(
        publishRelease({
          ...f,
          copy: () => Promise.reject(new Error("copy failed")),
        }),
      ).rejects.toThrow("copy failed");
      const journalPath = join(f.journalRoot, `${f.releaseId}.json`),
        original = await readFile(journalPath, "utf8");
      await writeFile(journalPath, "{");
      await expect(publishRelease({ ...f, copy })).rejects.toThrow();
      await writeFile(journalPath, original);
      await chmod(journalPath, 0o666);
      await expect(publishRelease({ ...f, copy })).rejects.toThrow("Unsafe");
      await chmod(journalPath, 0o600);
      const j = JSON.parse(original) as { stage: string };
      await writeFile(
        journalPath,
        JSON.stringify({ ...j, stage: "../source" }),
      );
      await expect(publishRelease({ ...f, copy })).rejects.toThrow(
        "Corrupt pending publication journal",
      );
      await writeFile(journalPath, original);
      await symlink(f.source, join(f.releasesRoot, j.stage, "outside"));
      await expect(publishRelease({ ...f, copy })).rejects.toThrow("External");
      expect(await readFile(join(f.source, "package.json"), "utf8")).toContain(
        fixtureVersion,
      );
    });
    it("recovers an interrupted copy that left a link before its destination", async () => {
      const f = await fixture();
      await expect(
        publishRelease({ ...f, copy: interruptedLinkCopy }),
      ).rejects.toThrow("interrupted");
      const stage = defined((await pending(f.releasesRoot))[0]);
      expect(await readlink(join(f.releasesRoot, stage, "native"))).toBe(
        "bin/run",
      );
      await expect(
        lstat(join(f.releasesRoot, stage, "bin")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(await publishRelease({ ...f, copy })).toEqual({
        releaseId: f.releaseId,
        reused: false,
      });
      expect(await pending(f.releasesRoot)).toEqual([]);
      expect(
        (await readdir(f.journalRoot)).filter((x) => x.endsWith(".json")),
      ).toEqual([]);
    });
    it("publishes another release and finishes periodic cleanup after such an interruption", async () => {
      const f = await fixture();
      await expect(
        publishRelease({ ...f, copy: interruptedLinkCopy }),
      ).rejects.toThrow("interrupted");
      const other = {
        ...f,
        releaseId: f.releaseId.replace("aaaaaaaaaaaa", "bbbbbbbbbbbb"),
      };
      expect(await publishRelease({ ...other, copy })).toEqual({
        releaseId: other.releaseId,
        reused: false,
      });
      const options = {
        releasesRoot: f.releasesRoot,
        journalRoot: f.journalRoot,
      };
      // A recent stage stays available as a retry candidate.
      expect(await collectReleasePublications(options)).toBe(0);
      expect(await pending(f.releasesRoot)).toHaveLength(1);
      expect(
        await collectReleasePublications({
          ...options,
          now: Date.now() + 25 * 3600_000,
        }),
      ).toBe(1);
      expect(await readdir(f.releasesRoot)).toEqual([other.releaseId]);
      expect(
        (await readdir(f.journalRoot)).filter((x) => x.endsWith(".json")),
      ).toEqual([]);
    });
    it("recovers an interrupted copy whose link leaves the stage by name but resolves inside it", async () => {
      const f = await fixture();
      await expect(
        publishRelease({ ...f, copy: interruptedLinkCopy }),
      ).rejects.toThrow("interrupted");
      const stage = join(
        f.releasesRoot,
        defined((await pending(f.releasesRoot))[0]),
      );
      await mkdir(join(stage, "a", "b"), { recursive: true });
      await writeFile(join(stage, "c"), "c");
      await symlink("a/b", join(stage, "d"));
      await symlink("d/../../c", join(stage, "e"));
      expect(await publishRelease({ ...f, copy })).toEqual({
        releaseId: f.releaseId,
        reused: false,
      });
      expect(await pending(f.releasesRoot)).toEqual([]);
    });
    it("keeps an interrupted stage whose unresolved link names a destination outside it", async () => {
      const f = await fixture();
      await expect(
        publishRelease({ ...f, copy: interruptedLinkCopy }),
      ).rejects.toThrow("interrupted");
      const stage = defined((await pending(f.releasesRoot))[0]);
      await symlink("../../absent", join(f.releasesRoot, stage, "outside"));
      await expect(publishRelease({ ...f, copy })).rejects.toThrow(
        "External release symlink",
      );
      await expect(
        collectReleasePublications({
          releasesRoot: f.releasesRoot,
          journalRoot: f.journalRoot,
          now: Date.now() + 25 * 3600_000,
        }),
      ).rejects.toThrow("External release symlink");
      expect(await pending(f.releasesRoot)).toEqual([stage]);
    });
    it("requires every link destination to exist in a completed copy and a published release", async () => {
      const f = await fixture();
      await expect(
        publishRelease({
          ...f,
          copy: async (s, d) => {
            await copy(s, d);
            await rm(join(d, "bin"), { recursive: true });
          },
        }),
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readdir(f.releasesRoot)).not.toContain(f.releaseId);
      await publishRelease({ ...f, copy });
      const target = join(f.releasesRoot, f.releaseId);
      await verifyPublishedRelease(target, f.releaseId);
      await symlink("absent", join(target, "unresolved"));
      await expect(
        verifyPublishedRelease(target, f.releaseId),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(publishRelease({ ...f, copy })).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
    it("detects a bad copy before the final name becomes visible", async () => {
      const f = await fixture();
      await expect(
        publishRelease({
          ...f,
          copy: async (s, d) => {
            await copy(s, d);
            await writeFile(join(d, "extra"), "not verified");
          },
        }),
      ).rejects.toThrow("differs");
      expect(await readdir(f.releasesRoot)).not.toContain(f.releaseId);
    });
  },
);

it.skipIf(process.platform !== "linux").each(["EIO", "ENOSPC"])(
  "does not publish after actual batched file sync rejects with %s; retry preserves the prior release",
  async (code) => {
    const f = await fixture();
    await publishRelease(f);
    const old = await readFile(
      join(f.releasesRoot, f.releaseId, "package.json"),
    );
    for (let n = 0; n < 12; n++)
      await writeFile(join(f.source, `file-${n}`), `data:${n}`);
    const next = {
      ...f,
      releaseId: f.releaseId.replace("aaaaaaaaaaaa", "bbbbbbbbbbbb"),
    };
    const probe = await open(join(f.source, "package.json"));
    const prototype = Object.getPrototypeOf(probe) as Pick<FileHandle, "sync">;
    await probe.close();
    const original = prototype.sync;
    let active = 0,
      peak = 0,
      rejected = false;
    const spy = vi.spyOn(prototype, "sync").mockImplementation(async function (
      this: FileHandle,
    ) {
      const info = await this.stat();
      if (info.isDirectory()) {
        expect(active).toBe(0);
        return original.call(this);
      }
      const path = await readlink(`/proc/self/fd/${this.fd}`);
      if (!path.includes(".pending-")) return original.call(this);
      peak = Math.max(peak, ++active);
      try {
        await delay(2);
        if (path.endsWith("/file-4")) {
          rejected = true;
          throw Object.assign(new Error(code), { code });
        }
        await original.call(this);
      } finally {
        active--;
      }
    });
    try {
      await expect(publishRelease(next)).rejects.toMatchObject({ code });
    } finally {
      spy.mockRestore();
    }
    expect(rejected).toBe(true);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
    expect(active).toBe(0);
    await expect(
      lstat(join(f.releasesRoot, next.releaseId)),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await publishRelease(next)).toMatchObject({ reused: false });
    expect(
      await readFile(join(f.releasesRoot, f.releaseId, "package.json")),
    ).toEqual(old);
  },
);
