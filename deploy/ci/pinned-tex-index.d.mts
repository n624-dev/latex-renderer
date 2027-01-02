import type {
  Descriptor,
  PeriodPins,
  Registry,
} from "../scripts/ghcr-base-publication.mjs";
import type { TexReviewOptions, TexPlatform } from "./daily-tex-review.mjs";

export type TexIndexPins = Partial<
  Record<"daily" | "revision" | "period", Pick<PeriodPins, "read">>
>;
export function pinnedTexIndexes(pins: TexIndexPins): {
  retain(parent: { digest: string; bytes: string }, tag: string): void;
  checkChild(
    digest: string,
    descriptor: Descriptor,
    image: NonNullable<Awaited<ReturnType<Registry["manifest"]>>>,
  ): void;
  reader(
    platforms: readonly (TexPlatform & { digest: string })[],
  ): TexReviewOptions["read"];
};
