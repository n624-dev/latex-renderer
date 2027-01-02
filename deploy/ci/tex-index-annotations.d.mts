import type { Architecture } from "../scripts/ghcr-base-publication.mjs";
import type { Key } from "./daily-tex-review.mjs";

export const indexLimit: number;
export function annotateNewTexIndex(
  bytes: string,
  children: Readonly<Record<Architecture, string>>,
  bundles: Partial<Record<Architecture, Uint8Array | null>>,
): Promise<string>;
export function readTexIndexBundle(
  bytes: string,
  trustedDigest: string,
  platform: Key & { configDigest: string },
): Promise<Uint8Array | null>;
