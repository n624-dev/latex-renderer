import {
  decodeOfflineFontReview,
  maxOfflineFontReviewBytes,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import { validFontSnapshot } from "@latex-renderer/database";

// Only the active server review can supply the digest and validity window.
export function offlineFontReview(
  bytes: Uint8Array,
  approvedSha256: string,
  now: number,
) {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength > maxOfflineFontReviewBytes ||
    !Number.isSafeInteger(now)
  )
    return;
  const copy = Buffer.from(bytes);
  if (sha256Hex(copy) !== approvedSha256) return;
  try {
    const review = decodeOfflineFontReview(copy);
    if (
      review.observedAt > now ||
      now >= review.expiresAt ||
      !validFontSnapshot([review.record])
    )
      return;
    return review;
  } catch {
    return;
  }
}
