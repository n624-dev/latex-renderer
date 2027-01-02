import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { constants } from "node:fs";
import {
  link,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimUnprotectedSources,
  protectBackupFiles,
  withBackupFontProtection,
  withBackupLeaseState,
  withBackupProtection,
  withBackupSourceProtection,
} from "../deploy/scripts/backup-source-protection.mjs";
import { acquireMutationLockOnHandle } from "../deploy/scripts/mutation-lock.mjs";

vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return { ...fs, open: vi.fn(fs.open) };
});
const fs =
  await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const source = "source_" + "1".repeat(32);
const job = "job_" + "2".repeat(32);
const font = "font_" + "3".repeat(64);
const ids = [source, job, font];
let root: string, guard: string;
const observe = () => withBackupProtection(root, (leases) => leases);
const leaseState = () => withBackupLeaseState(root, (state) => state);
const backup = (files = ids) =>
  protectBackupFiles(
    root,
    () => files,
    (rows) => rows,
  );

describe.runIf(process.platform === "linux")(
  "backup snapshot and lease ownership",
  () => {
    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), "backup-ownership-"));
      guard = join(root, "snapshot.lock");
    });
    afterEach(async () => {
      vi.mocked(open).mockReset();
      await rm(root, { recursive: true, force: true });
    });

    it("counts a locked empty array without adding IDs or blocking ordinary cleanup", async () => {
      const empty = await backup([]);
      try {
        const name = (await readdir(root)).find((entry) =>
          entry.startsWith("lease-"),
        );
        if (!name) throw new Error("Missing empty lease");
        const path = join(root, name);
        expect(await readFile(path, "utf8")).toBe("[]");
        expect((await stat(path)).mode & 0o7777).toBe(0o640);
        expect(await observe()).toEqual(new Set());
        expect(
          await claimUnprotectedSources(root, (held) =>
            held.includes(source) ? [] : [source],
          ),
        ).toEqual([source]);
        expect(await leaseState()).toEqual({
          protectedIds: new Set(),
          hasActiveLease: true,
        });
      } finally {
        await empty.release();
      }
      expect(await leaseState()).toEqual({
        protectedIds: new Set(),
        hasActiveLease: false,
      });
      expect(await readdir(root)).toEqual(["snapshot.lock"]);
    });

    it("counts unrelated and overlapping leases and ignores stale legacy arrays", async () => {
      const legacy = join(root, "lease-" + "0".repeat(36));
      await writeFile(legacy, JSON.stringify([source, source]));
      const owner = await acquireMutationLockOnHandle(await open(legacy, "r"));
      try {
        const unrelated = await backup([job]);
        try {
          expect(await leaseState()).toEqual({
            protectedIds: new Set([job, source]),
            hasActiveLease: true,
          });
          await owner.release();
          expect(await leaseState()).toEqual({
            protectedIds: new Set([job]),
            hasActiveLease: true,
          });
          expect(await readFile(legacy, "utf8")).toBe(
            JSON.stringify([source, source]),
          );
          expect(
            await withBackupSourceProtection(root, (held) => held),
          ).toEqual(new Set());
          expect(
            await withBackupFontProtection(root, (held) => held.has(font)),
          ).toBe(false);
          await expect(stat(legacy)).rejects.toMatchObject({ code: "ENOENT" });
          expect((await leaseState())?.hasActiveLease).toBe(true);
        } finally {
          await unrelated.release();
        }
      } finally {
        await owner.release();
      }
      expect((await leaseState())?.hasActiveLease).toBe(false);
    });

    it("skips the managed callback without coordination and preserves standalone behavior", async () => {
      const use = vi.fn(() => true);
      for (const directory of [undefined, ""]) {
        const standalone = await protectBackupFiles(
          directory,
          () => ids,
          (rows) => rows,
        );
        expect(standalone.files).toEqual(ids);
        await standalone.release();
        expect(await withBackupProtection(directory, (held) => held)).toEqual(
          new Set(),
        );
        expect(await withBackupLeaseState(directory, use)).toBeUndefined();
      }
      expect(await withBackupLeaseState(root, use)).toBeUndefined();
      expect(use).not.toHaveBeenCalled();
      expect(await readdir(root)).toEqual([]);
    });

    it("holds the same guard through the final async decision and propagates its failure once", async () => {
      await writeFile(guard, "", { mode: 0o440 });
      const competing = vi.fn(() => true);
      const decide = vi.fn(async () => {
        await setImmediate();
        expect(await withBackupLeaseState(root, competing)).toBeUndefined();
        expect(await observe()).toBeNull();
        throw new Error("decision failed");
      });
      await expect(withBackupLeaseState(root, decide)).rejects.toThrow(
        "decision failed",
      );
      expect(decide).toHaveBeenCalledTimes(1);
      expect(competing).not.toHaveBeenCalled();
      expect((await leaseState())?.hasActiveLease).toBe(false);
    });

    it("expires the synchronous identity check at guard replacement and release", async () => {
      await writeFile(guard, "");
      const expired = await withBackupLeaseState(root, (_, current) => {
        expect(current()).toBe(true);
        return current;
      });
      expect(expired?.()).toBe(false);
      await withBackupLeaseState(root, async (_, current) => {
        expect(current()).toBe(true);
        await rename(guard, guard + ".old");
        await writeFile(guard, "");
        expect(current()).toBe(false);
      });
    });

    it.each(["[", "{}", '["unknown"]', "[42]"])(
      "refuses a malformed live lease %s even alongside a valid one",
      async (contents) => {
        const path = join(root, "lease-" + "f".repeat(36));
        await writeFile(path, contents);
        const owner = await acquireMutationLockOnHandle(await open(path, "r"));
        try {
          const valid = await backup([]);
          try {
            const use = vi.fn(() => true);
            expect(await withBackupLeaseState(root, use)).toBeUndefined();
            expect(use).not.toHaveBeenCalled();
            expect(await observe()).toBeNull();
            expect(await readFile(path, "utf8")).toBe(contents);
          } finally {
            await valid.release();
          }
        } finally {
          await owner.release();
        }
      },
    );

    it("holds the guard through snapshot and lease registration, then releases it on failure", async () => {
      vi.mocked(open).mockImplementation(async (path, flags, mode) => {
        if (flags === "wx") {
          expect(await observe()).toBeNull();
          const file = await fs.open(path, flags, mode);
          vi.spyOn(file, "writeFile").mockRejectedValue(
            new Error("write failed"),
          );
          return file;
        }
        return fs.open(path, flags, mode);
      });
      await expect(
        protectBackupFiles(
          root,
          async () => {
            expect(await observe()).toBeNull();
            expect(await leaseState()).toBeUndefined();
            expect(
              await claimUnprotectedSources(root, () => ["claimed"]),
            ).toEqual([]);
            return ids;
          },
          (files) => files,
        ),
      ).rejects.toThrow("write failed");
      expect(await readdir(root)).toEqual(["snapshot.lock"]);
      expect(await observe()).toEqual(new Set());
    });

    it("keeps read-only and cleanup scans exclusive until async callbacks settle", async () => {
      expect(await observe()).toBeNull();
      expect(await readdir(root)).toEqual([]);
      expect(vi.mocked(open).mock.calls[0]?.[1]).toBe(
        constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
      );
      await writeFile(guard, "", { mode: 0o440 });
      const lease = await backup();
      try {
        const callback = vi.fn(async (leases: ReadonlySet<string> | null) => {
          expect(leases).toEqual(new Set(ids));
          await setImmediate();
          expect(await observe()).toBeNull();
          expect(
            await withBackupFontProtection(root, () => "collected"),
          ).toBeUndefined();
          throw new Error("callback failed");
        });
        await expect(withBackupProtection(root, callback)).rejects.toThrow(
          "callback failed",
        );
        expect(callback).toHaveBeenCalledTimes(1);
        const result = await withBackupFontProtection(root, async (leases) => {
          expect(leases).toEqual(new Set(ids));
          await setImmediate();
          expect(await observe()).toBeNull();
          return "done";
        });
        expect(result).toBe("done");
        expect(
          await withBackupSourceProtection(root, (leases) => leases),
        ).toEqual(new Set([source]));
      } finally {
        await lease.release();
      }
      expect(await observe()).toEqual(new Set());
    });

    it("keeps the guard while scanning and tolerates completion after open without recreating the lease", async () => {
      const lease = await backup();
      try {
        vi.mocked(open).mockImplementation(async (path, flags, mode) => {
          const file = await fs.open(path, flags, mode);
          if (String(path).startsWith(join(root, "lease-"))) {
            await expect(
              acquireMutationLockOnHandle(await fs.open(guard, "r")),
            ).rejects.toMatchObject({ code: "MUTATION_LOCK_BUSY" });
            await lease.release();
          }
          return file;
        });
        expect(await observe()).toEqual(new Set());
        expect(await readdir(root)).toEqual(["snapshot.lock"]);
      } finally {
        await lease.release();
      }
    });

    it("fails closed on a live lease read error and leaves it for the next scan", async () => {
      const lease = await backup();
      const claim = vi.fn(() => ["claimed"]);
      try {
        vi.mocked(open).mockImplementation(async (path, flags, mode) => {
          const file = await fs.open(path, flags, mode);
          if (String(path).startsWith(join(root, "lease-"))) {
            vi.spyOn(file, "readFile").mockRejectedValue(
              new Error("read failed"),
            );
          }
          return file;
        });
        expect(await observe()).toBeNull();
        expect(await leaseState()).toBeUndefined();
        await expect(claimUnprotectedSources(root, claim)).rejects.toThrow(
          "read failed",
        );
        expect(claim).not.toHaveBeenCalled();
        vi.mocked(open).mockReset();
        expect(await observe()).toEqual(new Set(ids));
      } finally {
        await lease.release();
      }
    });

    it("rejects a replaced guard before handoff and never follows a guard symlink", async () => {
      await expect(
        protectBackupFiles(
          root,
          async () => {
            await rename(guard, guard + ".old");
            await writeFile(guard, "");
            return ids;
          },
          (files) => files,
        ),
      ).rejects.toThrow(/changed/);
      expect((await readdir(root)).sort()).toEqual([
        "snapshot.lock",
        "snapshot.lock.old",
      ]);
      await rm(guard);
      await symlink(guard + ".old", guard);
      expect(await observe()).toBeNull();
      expect(await leaseState()).toBeUndefined();
      await expect(backup()).rejects.toMatchObject({ code: "ELOOP" });
    });

    it("never removes a replacement at release, including on a repeated release", async () => {
      const lease = await backup();
      const name = (await readdir(root)).find((entry) =>
        entry.startsWith("lease-"),
      );
      if (!name) throw new Error("Missing lease");
      const path = join(root, name);
      expect((await stat(path)).mode & 0o777).toBe(0o640);
      await rename(path, path + ".old");
      await writeFile(path, "replacement");
      await expect(lease.release()).rejects.toThrow(/changed/);
      await lease.release();
      expect(await readFile(path, "utf8")).toBe("replacement");
      const lock = await acquireMutationLockOnHandle(
        await open(path + ".old", "r"),
      );
      await lock.release();
    });

    it.each(["collision", "replacement", "chmod failure"])(
      "abandons publication without overwriting or unlinking another file on %s",
      async (fault) => {
        let pending = "",
          published = "";
        vi.mocked(open).mockImplementation(async (path, flags, mode) => {
          const handle = await fs.open(path, flags, mode);
          if (flags === "wx") {
            pending = String(path);
            published = join(root, basename(pending).slice(".pending-".length));
            if (fault === "collision") {
              await writeFile(published, "existing");
            } else if (fault === "replacement") {
              await rename(pending, pending + ".old");
              await writeFile(pending, "replacement");
            } else {
              vi.spyOn(handle, "chmod").mockRejectedValue(
                new Error("chmod failed"),
              );
            }
          }
          return handle;
        });
        if (fault === "collision") {
          await expect(backup()).rejects.toMatchObject({ code: "EEXIST" });
          expect(await readFile(published, "utf8")).toBe("existing");
          await expect(stat(pending)).rejects.toMatchObject({ code: "ENOENT" });
        } else if (fault === "replacement") {
          await expect(backup()).rejects.toThrow(/changed/);
          expect(await readFile(pending, "utf8")).toBe("replacement");
          await expect(stat(published)).rejects.toMatchObject({
            code: "ENOENT",
          });
        } else {
          await expect(backup()).rejects.toThrow("chmod failed");
          expect(await readdir(root)).toEqual(["snapshot.lock"]);
        }
        expect(await observe()).toEqual(new Set());
      },
    );

    it("reclaims only empty pending files left under the guard on the next backup", async () => {
      const pending = () => join(root, ".pending-lease-" + randomUUID());
      const empty = pending(),
        data = pending(),
        alias = pending(),
        other = pending();
      await writeFile(empty, "", { mode: 0o600 });
      await writeFile(data, "keep", { mode: 0o600 });
      await symlink(data, alias);
      await writeFile(other, "", { mode: 0o600 });
      await link(other, other + ".other");
      const lease = await backup();
      try {
        await expect(stat(empty)).rejects.toMatchObject({ code: "ENOENT" });
        expect(await readFile(alias, "utf8")).toBe("keep");
        expect((await stat(other)).nlink).toBe(2);
        expect(await observe()).toEqual(new Set(ids));
      } finally {
        await lease.release();
      }
    });

    it("refuses to unlink a different file after opening a stale lease", async () => {
      const path = join(root, "lease-" + "0".repeat(36));
      await writeFile(path, "incomplete");
      vi.mocked(open).mockImplementation(async (name, flags, mode) => {
        const file = await fs.open(name, flags, mode);
        if (name === path) {
          await rename(path, path + ".old");
          await writeFile(path, "replacement");
        }
        return file;
      });
      await expect(
        claimUnprotectedSources(root, () => ["claimed"]),
      ).rejects.toThrow(/changed/);
      expect(await readFile(path, "utf8")).toBe("replacement");
    });

    const phases = [
      "snapshot",
      "before chmod",
      "linked",
      "registration",
      "copy",
      "empty copy",
    ];
    it.each(phases)(
      "releases ownership on parent SIGKILL during %s",
      async (phase) => {
        // The managed guard already exists before the backup's private umask.
        await writeFile(guard, "", { mode: 0o660 });
        const snapshotIds = phase === "empty copy" ? [] : ids;
        const module = new URL(
          "../deploy/scripts/backup-source-protection.mjs",
          import.meta.url,
        );
        const owner = spawn(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const pause = () => new Promise(resolve => {
        process.once("message", resolve);
        process.send("held");
      });
      process.umask(0o077);
      const phase = process.argv[3];
      if (phase === "before chmod" || phase === "registration") {
        const open = fs.open;
        fs.open = async (...args) => {
          const file = await open(...args);
          if (args[1] === "wx") {
            if (phase === "before chmod") await pause();
            else file.writeFile = async () => {
              await file.write("[");
              await pause();
            };
          }
          return file;
        };
        syncBuiltinESMExports();
      } else if (phase === "linked") {
        const link = fs.link;
        fs.link = async (...args) => {
          await link(...args);
          await pause();
        };
        syncBuiltinESMExports();
      }
      const { protectBackupFiles } = await import(process.argv[1]);
      const lease = await protectBackupFiles(process.argv[2], async () => {
        if (process.argv[3] === "snapshot") await pause();
        return JSON.parse(process.argv[4]);
      }, files => files);
      await pause();
      await lease.release();
    `,
            module.href,
            root,
            phase,
            JSON.stringify(snapshotIds),
          ],
          {
            stdio: ["ignore", "ignore", "inherit", "ipc"],
            timeout: 15000,
          },
        );
        const stopped = once(owner, "close");
        try {
          const ready: unknown[] = await Promise.race([
            once(owner, "message"),
            stopped,
          ]);
          expect(ready[0]).toBe("held");
          const copying = phase === "copy" || phase === "empty copy";
          const held = new Set(snapshotIds);
          expect(await observe()).toEqual(copying ? held : null);
          expect(await leaseState()).toEqual(
            copying ? { protectedIds: held, hasActiveLease: true } : undefined,
          );
        } finally {
          owner.kill("SIGKILL");
          expect(await stopped).toEqual([null, "SIGKILL"]);
        }
        const files = await readdir(root);
        if (phase === "before chmod" || phase === "linked") {
          const pending = files.find((entry) =>
            entry.startsWith(".pending-lease-"),
          );
          if (!pending) throw new Error("Missing pending lease");
          const info = await stat(join(root, pending));
          expect(info.size).toBe(0);
          if (phase === "before chmod") {
            expect(info.mode & 0o777).toBe(0o600);
            expect(files.some((entry) => entry.startsWith("lease-"))).toBe(
              false,
            );
            // Model the other service account even when CI runs as the owner.
            vi.mocked(open).mockImplementation(async (path, flags, mode) => {
              if (
                path === join(root, pending) &&
                (typeof flags !== "number" || !(flags & 0o10000000))
              )
                throw Object.assign(new Error("private lease"), {
                  code: "EACCES",
                });
              return fs.open(path, flags, mode);
            });
          } else {
            expect(info.mode & 0o777).toBe(0o640);
            expect(info.nlink).toBe(2);
            expect(
              (await stat(join(root, pending.slice(".pending-".length)))).ino,
            ).toBe(info.ino);
          }
        }
        // Read-only scans leave both names alone and reject multiple links.
        expect(await observe()).toEqual(phase === "linked" ? null : new Set());
        expect(await leaseState()).toEqual(
          phase === "linked"
            ? undefined
            : { protectedIds: new Set(), hasActiveLease: false },
        );
        expect(await readdir(root)).toEqual(files);
        if (phase === "linked") expect(files).toHaveLength(3);
        else expect(files).toHaveLength(phase === "snapshot" ? 1 : 2);
        if (phase === "registration") {
          const name = files.find((entry) => entry.startsWith("lease-"));
          if (!name) throw new Error("Missing partial lease");
          const path = join(root, name);
          expect(await readFile(path, "utf8")).toBe("[");
          expect((await stat(path)).mode & 0o777).toBe(0o640);
        }
        const claim = vi.fn((protectedIds: string[]) => protectedIds);
        expect(await claimUnprotectedSources(root, claim)).toEqual([]);
        expect(claim).toHaveBeenCalledWith([]);
        expect(await readdir(root)).toEqual(["snapshot.lock"]);
      },
    );
  },
);
