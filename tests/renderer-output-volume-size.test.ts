import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rendererLoopMinimumBytes } from "../deploy/scripts/prepare-renderer-output.mjs";

const GiB = 1024 ** 3;
const tools = ["mkfs.ext4", "dumpe2fs", "e2fsck", "resize2fs"].map(
  (name) => `/usr/sbin/${name}`,
);
const run = (command: string, args: string[]) =>
  execFileSync(command, args, {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "pipe"],
  });

let root: string, image: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "renderer-output-volume-"));
  image = join(root, "output.ext4");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function geometry() {
  const header = run("/usr/sbin/dumpe2fs", ["-h", image]);
  const field = (name: string) =>
    Number(new RegExp(`^${name}: +(\\d+)$`, "m").exec(header)?.[1]);
  // The kernel withholds up to 4096 blocks from unprivileged writers.
  const withheld = Math.min(4096, Math.floor(field("Block count") / 50));
  return {
    blocks: field("Free blocks"),
    writable: field("Free blocks") - withheld,
    files: field("Inode count"),
    bsize: 4096,
  };
}

// Sparse files have the same ext4 layout as the allocated backing file.
function create(bytes: number, inodes: number) {
  writeFileSync(image, "");
  truncateSync(image, bytes);
  run("/usr/sbin/mkfs.ext4", [
    "-q",
    "-F",
    "-b",
    "4096",
    "-m",
    "0",
    "-N",
    String(Math.max(4096, 2 * inodes)),
    "-O",
    "project,quota",
    "-E",
    "quotatype=prjquota,nodiscard",
    image,
  ]);
  return geometry();
}

const limits = (bytes: number, inodes: number) => ({
  blocks: Math.ceil(bytes / 4096),
  inodes,
});

describe.skipIf(!tools.every((path) => existsSync(path)))(
  "managed ext4 volume size (sparse image files)",
  () => {
    it.each([
      ["default limits", limits(200 * 1024 ** 2, 2202)],
      ["many files", limits(200 * 1024 ** 2, 100_002)],
      ["2 GiB", limits(2 * GiB, 2202)],
      ["20 GiB", limits(20 * GiB, 2202)],
      ["130 GiB and many files", limits(130 * GiB, 500_002)],
    ])("holds the configured output at %s", (_name, requested) => {
      const volume = create(
        rendererLoopMinimumBytes(requested),
        requested.inodes,
      );
      expect(volume.writable).toBeGreaterThanOrEqual(requested.blocks);
      expect(volume.files).toBeGreaterThanOrEqual(requested.inodes);
    });

    it.each([
      ["more bytes", 2202, limits(20 * GiB, 2202)],
      ["more files", 2202, limits(200 * 1024 ** 2, 20_002)],
      [
        "more bytes on a volume with many inodes",
        100_002,
        limits(4 * GiB, 2202),
      ],
    ])("grows an existing volume for %s", (_name, inodes, requested) => {
      const size = 264 * 1024 ** 2;
      const current = create(size, inodes);
      truncateSync(
        image,
        rendererLoopMinimumBytes(requested, { ...current, size }),
      );
      run("/usr/sbin/e2fsck", ["-f", "-y", image]);
      run("/usr/sbin/resize2fs", [image]);
      const volume = geometry();
      expect(volume.writable).toBeGreaterThanOrEqual(requested.blocks);
      expect(volume.files).toBeGreaterThanOrEqual(requested.inodes);
    });
  },
);
