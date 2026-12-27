import { afterEach, expect, it, vi } from "vitest";
import { verifyRendererOutputQuota } from "../deploy/scripts/renderer-output-settings.mjs";
import {
  PROJECT_LIMITS_DELAYED,
  readProjectHardLimits,
  verifyScopedRendererStorage,
  type ScopedStorage,
} from "../deploy/scripts/scoped-renderer-storage.mjs";

const fs = vi.hoisted(() => ({
  lstatSync: vi.fn(),
  statfsSync: vi.fn(),
  readFileSync: vi.fn(),
  realpathSync: vi.fn((path: string) => path),
  execFileSync: vi.fn(),
}));

vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  ...fs,
}));
vi.mock("node:child_process", () => ({ execFileSync: fs.execFileSync }));

afterEach(() => vi.clearAllMocks());

it.each([
  { filesystem: "ext4", type: 0xef53n, magic: "ef53" },
  { filesystem: "xfs", type: 0x58465342n, magic: "58465342" },
] as const)(
  "requires actual hard quotas on $filesystem even when projected totals still fit",
  ({ filesystem, type, magic }) => {
    const root = "/fixtures/output";
    const pool = `${root}/.latex-renderer-output/work`;
    const storage: ScopedStorage = {
      filesystem,
      magic,
      inode: "2",
      device: "1",
      workspaceInode: "3",
      filesystemId: { location: "/output", source: "/dev/fixture" },
      operatorStorage: true,
      directoryConfirmed: false,
      quota: { kind: "project", project: "1847" },
    };
    fs.lstatSync.mockImplementation((path: string) => ({
      isDirectory: () => true,
      dev: 1n,
      ino: path === pool ? 3n : 2n,
      uid: 0n,
      mode: 0o700n,
    }));
    fs.readFileSync.mockReturnValue(
      `1 0 8:1 / /fixtures rw - ${filesystem} /dev/fixture rw,prjquota\n`,
    );
    fs.statfsSync.mockImplementation((path: string) => ({
      type,
      bsize: 4096n,
      blocks: path === "/fixtures" ? 1000n : 10n,
      files: path === "/fixtures" ? 1000n : 40n,
    }));
    const quota = {
      device: "1",
      inode: "3",
      project: "1847",
      hardBytes: "40960",
      hardInodes: "40",
      enforced: true,
    };
    fs.execFileSync.mockImplementation((command: string) =>
      command.endsWith("/lsattr") ? "1847 -----P----" : JSON.stringify(quota),
    );

    const managed = () =>
      verifyRendererOutputQuota(pool, {
        blocks: 10,
        inodes: 40,
        filesystem,
        project: 1847,
      });
    const external = () =>
      verifyScopedRendererStorage(storage, 40960, 40, root);
    const effective = {
      byteLimitEffective: true,
      fileCountLimitEffective: true,
    };
    const unverified = {
      byteLimitEffective: false,
      fileCountLimitEffective: false,
    };
    expect(managed()).toEqual(effective);
    expect(fs.execFileSync).toHaveBeenCalledWith(
      "/usr/bin/python3",
      [
        "-I",
        "-B",
        "-S",
        expect.stringMatching(/\/renderer-project-quota\.py$/),
        ...(process.getuid?.() === 0 ? ["read", pool] : ["client"]),
      ],
      expect.anything(),
    );
    expect(external()).toMatchObject(effective);

    // The projected totals do not change when the operator moves the limits to the soft fields.
    quota.hardBytes = "0";
    quota.hardInodes = "0";
    expect.soft(managed()).toEqual(unverified);
    expect.soft(external()).toMatchObject(unverified);
    // A previously recorded filesystem ceiling can also become project-projected.
    expect(
      verifyScopedRendererStorage(
        {
          ...storage,
          quota: { kind: "filesystem-capacity" },
        },
        40960,
        40,
        root,
      ),
    ).toMatchObject(unverified);

    Object.assign(quota, { hardBytes: "81920", hardInodes: "80" });
    expect.soft(managed()).toEqual(unverified);
    expect.soft(external()).toMatchObject(unverified);

    Object.assign(quota, {
      hardBytes: "40960",
      hardInodes: "40",
      enforced: false,
    });
    expect(managed).toThrow("enforcement changed");
    expect.soft(external()).toMatchObject(unverified);
  },
);

it
  .skipIf(typeof process.getuid !== "function")
  .each(["eof", "timeout", "reset"])(
  "rechecks a quota socket after %s and verifies the new answer",
  (failure) => {
    const uid = vi.spyOn(process, "getuid").mockReturnValue(1000);
    fs.lstatSync.mockReturnValue({ dev: 1n, ino: 3n });
    fs.readFileSync.mockReturnValue(
      "1 0 8:1 / /fixtures rw - ext4 /dev/fixture rw,prjquota\n",
    );
    const answer = {
      device: "1",
      inode: "3",
      project: "1847",
      enforced: true,
      hardBytes: "40960",
      hardInodes: "40",
    };
    fs.execFileSync
      .mockImplementationOnce(() => {
        if (failure === "eof") return "";
        throw Object.assign(new Error("query failed"), {
          stderr:
            failure === "timeout"
              ? "timed out\n"
              : "[Errno 104] Connection reset by peer\n",
        });
      })
      .mockReturnValueOnce(JSON.stringify(answer));
    try {
      expect(readProjectHardLimits("/fixtures/output", 1847)).toEqual({
        bytes: 40960n,
        files: 40n,
      });
      expect(fs.execFileSync).toHaveBeenCalledTimes(2);
      fs.execFileSync.mockReturnValueOnce(
        JSON.stringify({ ...answer, enforced: false }),
      );
      expect(() => readProjectHardLimits("/fixtures/output", 1847)).toThrow(
        "enforcement changed",
      );
      expect(fs.execFileSync).toHaveBeenCalledTimes(3);
    } finally {
      uid.mockRestore();
    }
  },
);
it.each([
  {
    reason: "the reader misses its deadline",
    failure: { code: "ETIMEDOUT" },
    delayed: true,
  },
  {
    reason: "the quota socket answers too late",
    failure: { status: 1, stderr: "timed out\n" },
    delayed: true,
  },
  {
    reason: "the quota is refused",
    failure: { status: 1, stderr: "Output project inheritance is inactive\n" },
    delayed: false,
  },
])("reports whether $reason only delays the limits", ({ failure, delayed }) => {
  fs.lstatSync.mockReturnValue({ dev: 1n, ino: 3n });
  fs.readFileSync.mockReturnValue(
    "1 0 8:1 / /fixtures rw - ext4 /dev/fixture rw,prjquota\n",
  );
  fs.execFileSync.mockImplementation(() => {
    throw Object.assign(new Error("reader failed"), failure);
  });
  let error: unknown;
  try {
    readProjectHardLimits("/fixtures/output", 1847);
  } catch (caught) {
    error = caught;
  }
  expect(error).toMatchObject({
    message: "The renderer output project hard limits could not be read",
  });
  expect((error as NodeJS.ErrnoException).code === PROJECT_LIMITS_DELAYED).toBe(
    delayed,
  );
});
