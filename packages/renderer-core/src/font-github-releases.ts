import { releaseMetadataSchema } from "@latex-renderer/contracts/font-supply";
import { offlineFontReview } from "./font-offline-review.js";

export function githubReleaseRecord(
  bytes: Uint8Array,
  approval: {
    sha256: string;
    repository: string;
    repositoryId: number;
  },
  now: number,
  deadline = now,
) {
  const review = offlineFontReview(bytes, approval.sha256, now);
  if (!review || review.expiresAt < deadline) return;
  const parsed = releaseMetadataSchema.safeParse(review.metadata);
  if (!parsed.success) return;
  const { repository, repositoryId, tag, assets } = parsed.data;
  const [asset] = assets;
  const { record } = review;
  const { source, version, artifact } = record.entry.source;
  if (
    !asset ||
    source !== "github-releases" ||
    repository !== approval.repository ||
    repositoryId !== approval.repositoryId ||
    tag !== version ||
    record.path !== `${repository}/releases/download/${tag}/${asset.name}` ||
    asset.digest !== "sha256:" + artifact.sha256 ||
    asset.size !== artifact.size ||
    asset.redirectPath !== record.releaseAssetPath ||
    !asset.redirectPath.startsWith(
      `github-production-release-asset/${repositoryId}/`,
    ) ||
    asset.name.endsWith(".zip") !== (record.member !== null)
  )
    return;
  return record;
}
