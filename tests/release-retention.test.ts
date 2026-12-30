import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import filesystem from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { holdGeneration } from "./fixtures/hold-generation.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureReleaseRetention,
  collectReleases,
  collectHelperStages,
  validateLedger,
} from "../deploy/scripts/release-retention.mjs";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), "release-retention-"),
  );
  roots.push(root);
  await chmod(root, 0o700);
  const releasesRoot = join(root, "releases"),
    currentLink = join(root, "current"),
    statePath = join(root, "retention.json");
  await mkdir(releasesRoot, { mode: 0o700 });
  const id = (n: number) =>
    `v1.0.${n}-${String(n).padStart(40, "a").slice(0, 12)}`;
  async function create(n: number) {
    const path = join(releasesRoot, id(n));
    await mkdir(path, { mode: 0o750 });
    await writeFile(
      join(path, ".latex-renderer-release.json"),
      JSON.stringify({
        version: `1.0.${n}`,
        commit: String(n).padStart(40, "a"),
      }),
      { mode: 0o640 },
    );
    await writeFile(join(path, "payload"), String(n), { mode: 0o640 });
    return id(n);
  }
  async function activate(n: number) {
    await unlink(currentLink).catch(() => {});
    await symlink(join(releasesRoot, id(n)), currentLink);
  }
  return { root, releasesRoot, currentLink, statePath, id, create, activate };
}
describe.skipIf(process.platform !== "linux")(
  "successful release and recovery-reference retention",
  () => {
    it("collects only marked inactive helper stages and resumes its own partial trash without following an external link", async () => {
      const f = await fixture();
      for (const name of [
        "privileged-abcdef",
        ".gc-privileged-rollback-ABCDEF",
        "privileged-legacy",
      ]) {
        const path = join(f.root, name);
        await mkdir(path, { mode: 0o700 });
        await writeFile(join(path, "data"), "retained");
      }
      const managed = join(f.root, "privileged-abcdef");
      await writeFile(join(managed, ".helper-stage-v2"), '{"format":2}', {
        mode: 0o600,
      });
      await symlink(f.releasesRoot, join(managed, "outside"));
      await expect(
        collectHelperStages({
          root: f.root,
          beforeCollection: () =>
            Promise.reject(new Error("uncertain metadata")),
        }),
      ).rejects.toThrow("uncertain metadata");
      for (const name of [
        "privileged-abcdef",
        ".gc-privileged-rollback-ABCDEF",
      ])
        expect(await readFile(join(f.root, name, "data"), "utf8")).toBe(
          "retained",
        );
      expect(await collectHelperStages({ root: f.root })).toBe(2);
      expect(
        await readFile(join(f.root, "privileged-legacy", "data"), "utf8"),
      ).toBe("retained");
      expect((await lstat(f.releasesRoot)).isDirectory()).toBe(true);
    });
    it("rechecks after moving a helper stage to trash and on retry", async () => {
      const f = await fixture();
      const stage = join(f.root, "bootstrap-ABCDEF");
      const trash = join(f.root, ".gc-bootstrap-ABCDEF");
      await mkdir(stage, { mode: 0o700 });
      await writeFile(join(stage, ".helper-stage-v2"), '{"format":2}', {
        mode: 0o600,
      });
      await writeFile(join(stage, "payload"), "keep");
      let pending = true;
      const collect = () =>
        collectHelperStages({
          root: f.root,
          beforeCollection: async () => {
            if (
              pending &&
              (await readdir(f.root)).includes(".gc-bootstrap-ABCDEF")
            )
              throw new Error("pending setup");
          },
        });
      await expect(collect()).rejects.toThrow("pending setup");
      await expect(collect()).rejects.toThrow("pending setup");
      expect(await readFile(join(trash, "payload"), "utf8")).toBe("keep");
      pending = false;
      expect(await collect()).toBe(1);
      expect(await readdir(f.root)).toEqual(["releases"]);
    });
    it("refuses helper-stage mount traversal", async () => {
      const f = await fixture(),
        path = join(f.root, "privileged-abcdef");
      await mkdir(path, { mode: 0o700 });
      await writeFile(join(path, ".helper-stage-v2"), '{"format":2}', {
        mode: 0o600,
      });
      await expect(
        collectHelperStages({
          root: f.root,
          mountPaths: [join(path, "nested")],
        }),
      ).rejects.toThrow("Mounted");
      expect((await lstat(path)).isDirectory()).toBe(true);
    });
    it.each([
      ["deletion-recorded", false],
      ["trashed", false],
      ["deleted", false],
      ["trashed", true],
      ["deleted", true],
    ] as const)(
      "resumes interrupted deletion at %s (busy on retry %s)",
      async (phase, busy) => {
        const f = await fixture();
        await f.create(1);
        await f.activate(1);
        await captureReleaseRetention(f);
        await f.create(2);
        await f.create(3);
        await f.activate(3);
        await expect(
          collectReleases({
            ...f,
            releaseId: f.id(3),
            checkpoint: (p) =>
              p === phase
                ? Promise.reject(new Error("interrupted"))
                : Promise.resolve(),
          }),
        ).rejects.toThrow("interrupted");
        const retry = { ...f, releaseId: f.id(3), markVerified: false };
        const journal = async () => {
          const ledger = JSON.parse(await readFile(f.statePath, "utf8")) as {
            deleting: { id: string; trash: string }[];
          };
          return ledger.deleting;
        };
        const pending = await journal();
        expect(pending).toMatchObject([{ id: f.id(2) }]);
        const trash = pending[0]?.trash;
        if (!trash) throw new Error("Missing journaled trash name");
        const entries = await readdir(f.releasesRoot);
        expect(entries.includes(f.id(2))).toBe(phase === "deletion-recorded");
        expect(entries.includes(trash)).toBe(phase === "trashed");
        const before = await readFile(f.statePath);
        const next = f.statePath + ".next";
        await writeFile(next, "interrupted write", { mode: 0o600 });
        await expect(
          collectReleases({
            ...retry,
            beforeCollection: () =>
              Promise.reject(new Error("recovery pending")),
          }),
        ).rejects.toThrow("recovery pending");
        expect(await readFile(f.statePath)).toEqual(before);
        expect(await readFile(next, "utf8")).toBe("interrupted write");
        expect(await readdir(f.releasesRoot)).toEqual(entries);
        if (busy) {
          // A launcher can obtain the shared lock after the collector dies,
          // before noticing that its previously opened directory is gone.
          const lock = await holdGeneration(
            f.root,
            join(f.releasesRoot, f.id(2)),
          );
          try {
            expect((await collectReleases(retry)).removed).toBe(0);
            expect(await journal()).toEqual(pending);
            expect(await readdir(f.releasesRoot)).toEqual(entries);
          } finally {
            await lock.close();
          }
        }
        expect((await collectReleases(retry)).removed).toBe(1);
        expect(await readdir(f.releasesRoot)).toEqual([f.id(1), f.id(3)]);
        expect(await journal()).toEqual([]);
      },
    );
    it.each(["deletion-recorded", "trashed", "deleted"])(
      "stops at a late conflict after %s and resumes only the recorded deletion",
      async (phase) => {
        const f = await fixture();
        await f.create(1);
        await f.activate(1);
        await captureReleaseRetention(f);
        await f.create(2);
        let conflict = false;
        const options = {
          ...f,
          releaseId: f.id(1),
          markVerified: false,
          beforeCollection: () => {
            if (conflict) return Promise.reject(new Error("pending reload"));
            return Promise.resolve();
          },
        };
        await expect(
          collectReleases({
            ...options,
            checkpoint: (step) => {
              conflict = step === phase;
              return Promise.resolve();
            },
          }),
        ).rejects.toThrow("pending reload");
        const ledger = validateLedger(
          JSON.parse(await readFile(f.statePath, "utf8")),
        );
        const trash = ledger.deleting[0]?.trash;
        if (!trash) throw new Error("Missing trash name");
        expect(trash).toEqual(expect.any(String));
        expect(ledger.deleting).toEqual([{ id: f.id(2), trash }]);
        const entries = await readdir(f.releasesRoot);
        expect(entries.includes(f.id(2))).toBe(phase === "deletion-recorded");
        expect(entries.includes(trash)).toBe(phase === "trashed");
        conflict = false;
        expect((await collectReleases(options)).removed).toBe(1);
        expect(await readdir(f.releasesRoot)).toEqual([f.id(1)]);
      },
    );
    it("publishes the root ledger through a fresh private descriptor even under the GC group", async () => {
      const f = await fixture();
      await f.create(1);
      await f.activate(1);
      const host = { ...f, uid: 0 };
      const next = f.statePath + ".next";
      // Simulate only ownership so unprivileged CI can exercise the host path.
      const { open, lstat: inspect } = filesystem;
      let group = 901;
      let fault = "";
      const owners: number[][] = [];
      const metadata = vi
        .spyOn(filesystem, "lstat")
        .mockImplementation(async (path) => {
          const info = await inspect(path);
          if (String(path).startsWith(f.root + "/") || path === f.root)
            info.uid = 0;
          if (path === next) info.gid = group;
          return info;
        });
      const files = vi
        .spyOn(filesystem, "open")
        .mockImplementation(async (...args) => {
          const file = await open(...args);
          if (args[0] === next) {
            expect(args.slice(1)).toEqual(["wx", 0o600]);
            group = 901;
            file.chown = (uid, gid) => {
              owners.push([uid, gid]);
              if (fault === "chown")
                return Promise.reject(new Error("chown failed"));
              if (fault !== "group") group = gid;
              return Promise.resolve();
            };
            if (fault === "chmod")
              file.chmod = () => Promise.reject(new Error("chmod failed"));
          }
          return file;
        });
      syncBuiltinESMExports();
      try {
        await captureReleaseRetention(host);
        const releaseId = await f.create(2);
        await f.activate(2);
        await collectReleases({ ...host, releaseId });
        const gc = () =>
          collectReleases({ ...host, releaseId, markVerified: false });
        const old = await readFile(f.statePath, "utf8");
        await gc();
        expect(owners).toEqual([
          [0, 0],
          [0, 0],
          [0, 0],
        ]);
        expect(group).toBe(0);
        expect((await inspect(f.statePath)).mode & 0o7777).toBe(0o600);
        expect(await readFile(f.statePath, "utf8")).toBe(old);
        expect(validateLedger(JSON.parse(old))).toMatchObject({
          previous: f.id(1),
          successful: [{ id: releaseId }, { id: f.id(1) }],
          deleting: [],
        });
        const published = await inspect(f.statePath);
        await f.create(3);
        for (fault of ["chown", "chmod", "group"]) {
          await expect(gc()).rejects.toThrow(
            fault === "group" ? "Unsafe staged" : fault + " failed",
          );
          expect((await inspect(f.statePath)).ino).toBe(published.ino);
          expect(await readFile(f.statePath, "utf8")).toBe(old);
          expect((await readdir(f.releasesRoot)).sort()).toEqual([
            f.id(1),
            releaseId,
            f.id(3),
          ]);
        }
      } finally {
        files.mockRestore();
        metadata.mockRestore();
        syncBuiltinESMExports();
      }
    });
    it("periodic GC does not label a failed active candidate as a successful release", async () => {
      const f = await fixture();
      await f.create(1);
      await f.activate(1);
      await captureReleaseRetention(f);
      await f.create(2);
      await f.activate(2);
      await collectReleases({ ...f, releaseId: f.id(2), markVerified: false });
      expect(JSON.parse(await readFile(f.statePath, "utf8"))).toMatchObject({
        successful: [{ id: f.id(1) }],
      });
    });
    it("keeps an inactive service release until its last shared lock closes", async () => {
      const f = await fixture();
      await f.create(1);
      await f.activate(1);
      await captureReleaseRetention(f);
      const id = await f.create(2);
      const releaseId = await f.create(3);
      await f.activate(3);
      const lock = await holdGeneration(f.root, join(f.releasesRoot, id));
      try {
        expect((await collectReleases({ ...f, releaseId })).retained).toContain(
          id,
        );
        expect(
          await readFile(join(f.releasesRoot, id, "payload"), "utf8"),
        ).toBe("2");
      } finally {
        await lock.close();
      }
      expect((await collectReleases({ ...f, releaseId })).removed).toBe(1);
    });
    it("does not let failed candidates with newer mtimes displace the last known-good release", async () => {
      const f = await fixture();
      await f.create(1);
      await f.activate(1);
      await captureReleaseRetention(f);
      for (const n of [2, 3, 4]) {
        await f.create(n);
        await utimes(
          join(f.releasesRoot, f.id(n)),
          new Date("2099-01-01"),
          new Date("2099-01-01"),
        );
      }
      await f.create(5);
      await f.activate(5);
      const result = await collectReleases({ ...f, releaseId: f.id(5) });
      expect(result.removed).toBe(3);
      expect(await readdir(f.releasesRoot)).toEqual(
        expect.arrayContaining([f.id(1), f.id(5)]),
      );
      expect(JSON.parse(await readFile(f.statePath, "utf8"))).toMatchObject({
        previous: f.id(1),
        successful: [{ id: f.id(5) }, { id: f.id(1) }],
      });
    });
    it("keeps three successful generations plus live recovery references, then collects after unprotection", async () => {
      const f = await fixture();
      await f.create(1);
      await f.activate(1);
      await captureReleaseRetention(f);
      for (const n of [2, 3, 4, 5]) {
        await captureReleaseRetention(f);
        await f.create(n);
        await f.activate(n);
        await collectReleases({
          ...f,
          releaseId: f.id(n),
          protectedIds: [f.id(1)],
        });
      }
      expect(await readdir(f.releasesRoot)).toEqual(
        expect.arrayContaining([f.id(1), f.id(3), f.id(4), f.id(5)]),
      );
      await collectReleases({ ...f, releaseId: f.id(5) });
      expect(await readdir(f.releasesRoot)).toEqual([
        f.id(3),
        f.id(4),
        f.id(5),
      ]);
    });
    it("does not promote an unverified active candidate on retry/restart", async () => {
      const f = await fixture();
      await f.create(1);
      await f.activate(1);
      await captureReleaseRetention(f);
      await f.create(2);
      await f.activate(2);
      await captureReleaseRetention(f);
      expect(JSON.parse(await readFile(f.statePath, "utf8"))).toMatchObject({
        previous: f.id(1),
        successful: [{ id: f.id(1) }],
      });
      await f.create(3);
      await f.activate(3);
      await collectReleases({ ...f, releaseId: f.id(3) });
      expect(await readdir(f.releasesRoot)).toEqual([f.id(1), f.id(3)]);
    });
    it.each([
      "corrupt-state",
      "wrong-current",
      "external-link",
      "nested-mount",
      "wrong-metadata",
      "writable-dir",
    ] as const)("fails closed before any deletion: %s", async (fault) => {
      const f = await fixture();
      await f.create(1);
      await f.activate(1);
      await captureReleaseRetention(f);
      await f.create(2);
      await f.create(3);
      await f.activate(3);
      let mountPaths: string[] = [];
      if (fault === "corrupt-state") await writeFile(f.statePath, "{");
      if (fault === "wrong-current") await f.activate(2);
      if (fault === "external-link")
        await symlink(f.root, join(f.releasesRoot, f.id(2), "outside"));
      if (fault === "nested-mount")
        mountPaths = [join(f.releasesRoot, f.id(2), "nested")];
      if (fault === "wrong-metadata")
        await writeFile(
          join(f.releasesRoot, f.id(2), ".latex-renderer-release.json"),
          "{}",
        );
      if (fault === "writable-dir")
        await chmod(join(f.releasesRoot, f.id(2)), 0o770);
      await expect(
        collectReleases({ ...f, releaseId: f.id(3), mountPaths }),
      ).rejects.toThrow();
      expect(await readdir(f.releasesRoot)).toHaveLength(3);
      expect((await lstat(f.root)).isDirectory()).toBe(true);
    });
    it("rejects malicious protected IDs and corrupted pre-switch metadata", async () => {
      const f = await fixture();
      await f.create(1);
      await f.activate(1);
      await captureReleaseRetention(f);
      await expect(
        collectReleases({
          ...f,
          releaseId: f.id(1),
          protectedIds: ["../elsewhere"],
        }),
      ).rejects.toThrow("identity");
      await writeFile(f.statePath, "{}");
      await expect(captureReleaseRetention(f)).rejects.toThrow("Corrupt");
    });
  },
);
