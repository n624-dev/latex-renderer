import type {
  Key,
  TexPlatform,
  TexReviewOptions,
} from "./daily-tex-review.mjs";

export const maxBundleBytes: number;
export function bundleKey(key: Key): string;
export type TexBundleLoader = (
  key: string,
  limit: number,
) => Promise<Uint8Array | null>;
export function produceTexBundle(
  directory: string,
  platform: Key & { configDigest: string },
  expectedReceipt?: Uint8Array,
): Promise<
  | { status: "ok"; key: string; bytes: Uint8Array }
  | { status: "unavailable" | "invalid" }
>;
export function texBundleReader(
  platforms: readonly TexPlatform[],
  load: TexBundleLoader,
): TexReviewOptions["read"];
