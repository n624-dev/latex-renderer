import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { z } from "zod";
import {
  debianVerifier,
  type DebianFetchPolicy,
} from "@latex-renderer/renderer-core";
import type { FontRuntime } from "./font-runtime.js";

const MiB = 1024 ** 2;
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

// Fixed filenames, outside the database and storage tree. A missing or
// malformed optional input must not prevent a local transfer or API startup.
export function fontInputs(directory = "/run/latex-renderer-fonts", uid = 0) {
  function* chunks(name: string, limit: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const parent = lstatSync(directory);
    if (!parent.isDirectory() || parent.uid !== uid || parent.mode & 0o022)
      throw new Error("Untrusted font input directory");
    const path = join(directory, name);
    const fd = openSync(path, flags);
    try {
      const before = fstatSync(fd, { bigint: true });
      if (
        !before.isFile() ||
        before.uid !== BigInt(uid) ||
        before.nlink !== 1n ||
        before.mode & 0o027n ||
        before.size <= 0n ||
        before.size > BigInt(limit)
      )
        throw new Error("Invalid font input");
      for (let left = Number(before.size); left > 0;) {
        signal?.throwIfAborted();
        const bytes = Buffer.alloc(Math.min(left, MiB));
        const count = readSync(fd, bytes);
        if (!count) throw new Error("Incomplete font input");
        left -= count;
        yield bytes.subarray(0, count);
      }
      const after = lstatSync(path, { bigint: true });
      if (
        before.ino !== after.ino ||
        before.dev !== after.dev ||
        before.ctimeNs !== after.ctimeNs
      )
        throw new Error("Font input replaced");
    } finally {
      closeSync(fd);
    }
  }
  function read(name: string, limit = 65536, signal?: AbortSignal) {
    return Buffer.concat([...chunks(name, limit, signal)]);
  }
  function parse<T>(name: string, schema: z.ZodType<T>): T | undefined {
    try {
      return schema.parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(read(name)),
        ),
      );
    } catch {
      return;
    }
  }
  function identity(name: string) {
    const { dev, ino, ctimeNs } = lstatSync(join(directory, name), {
      bigint: true,
    });
    return [dev, ino, ctimeNs];
  }
  return { read, parse, chunks, uid, identity };
}
export type FontInputs = ReturnType<typeof fontInputs>;

const natural = z.int().nonnegative();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const debianPolicy = z.strictObject({
  suite: z.string(),
  codename: z.string(),
  architecture: z.enum(["amd64", "arm64"]),
  primaryFingerprint: z.string(),
  signerFingerprint: z.string(),
  keySha256: digest,
  trustExpiresAt: natural,
  minimumReleaseDate: natural,
});
export function debianInputs(
  inputs: FontInputs,
): Pick<FontRuntime, "debian" | "trustCurrent"> | undefined {
  const policy = inputs.parse("debian.json", debianPolicy);
  if (!policy) return;
  try {
    const key = inputs.identity("archive-key");
    const trust = { ...policy, publicKey: inputs.read("archive-key", MiB) };
    const { base } = debianVerifier(trust);
    const debian: DebianFetchPolicy = {
      ...trust,
      localRelease(signal) {
        return Promise.resolve({
          inRelease: {
            path: base + "InRelease",
            bytes: inputs.read("InRelease", MiB + 65536 + 64, signal),
          },
        });
      },
      packages(index, signal) {
        return Promise.resolve({
          chunks: inputs.chunks(
            "Packages",
            Math.min(index.size, 256 * MiB),
            signal,
          ),
        });
      },
    };
    return {
      debian,
      trustCurrent() {
        try {
          return (
            isDeepStrictEqual(
              policy,
              inputs.parse("debian.json", debianPolicy),
            ) && isDeepStrictEqual(key, inputs.identity("archive-key"))
          );
        } catch {
          return false;
        }
      },
    };
  } catch {
    return;
  }
}
