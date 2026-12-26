import type { Stats } from "node:fs";
export function preflightBuilder(
  worker?: string,
): Promise<Record<string, string>>;
export function requireBuilderPath(
  info: Pick<Stats, "uid" | "mode" | "isSocket" | "isDirectory">,
  uid: number,
  socket?: boolean,
): void;
export function requireBuildSpace(
  volumes: Array<{
    fs: { fsid: number; bavail: number; bsize: number };
    gib: number;
  }>,
): void;
export function verifyBuilderBase(
  base: {
    digest: string;
    imageId: string;
    nativeDigests?: string[];
    localBuild?: boolean;
    digests?: string[];
  },
  registry: { manifest: (id: string) => Promise<unknown> },
  architecture: string,
): Promise<string[]>;
