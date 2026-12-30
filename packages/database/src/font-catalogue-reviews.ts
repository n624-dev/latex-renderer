import type { DatabaseSync } from "node:sqlite";
import {
  decodeOfflineFontReview,
  maxOfflineFontReviewBytes,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import { validFontSnapshot } from "./font-catalogue-snapshot.js";

// Check historical integrity even for revoked and expired rows. Backups
// have no access to current approvals or the actor's source policy.
export function storedFontReviews(db: DatabaseSync) {
  const objects = new Map(
    db
      .prepare(
        `SELECT name,type FROM main.sqlite_schema WHERE name IN
    ('font_catalogue_reviews','unique_catalogue_review','immutable_catalogue_review','retain_catalogue_review')`,
      )
      .all()
      .map(({ name, type }) => [name, type]),
  );
  if (
    objects.get("font_catalogue_reviews") !== "table" ||
    objects.get("unique_catalogue_review") !== "trigger" ||
    objects.get("immutable_catalogue_review") !== "trigger" ||
    objects.get("retain_catalogue_review") !== "trigger"
  )
    throw new Error("Incomplete font backup schema");

  const rows = [];
  let total = 0;
  for (const row of db
    .prepare(
      `SELECT source,item_id,version,artifact_sha256,artifact_size,review_sha256,revoked,
       CASE WHEN length(review)<=? THEN review END AS bytes
     FROM main.font_catalogue_reviews ORDER BY source,item_id,version LIMIT 4097`,
    )
    .iterate(maxOfflineFontReviewBytes)) {
    const { bytes, review_sha256: sha256, revoked } = row;
    if (
      !(bytes instanceof Uint8Array) ||
      typeof sha256 !== "string" ||
      rows.length >= 4096 ||
      (total += bytes.byteLength) > 8 * 1024 ** 2 ||
      sha256Hex(bytes) !== sha256 ||
      (revoked !== 0 && revoked !== 1)
    )
      throw new Error("Invalid stored font review");
    const { record, observedAt, expiresAt } = decodeOfflineFontReview(bytes);
    const pin = record.entry.source;
    if (
      (pin.source !== "github-releases" && pin.source !== "fontsource") ||
      pin.source !== row.source ||
      pin.itemId !== row.item_id ||
      pin.version !== row.version ||
      pin.artifact.sha256 !== row.artifact_sha256 ||
      pin.artifact.size !== row.artifact_size ||
      observedAt >= expiresAt ||
      record.entry.license?.basis !== "review"
    )
      throw new Error("Invalid stored font review binding");
    rows.push({
      record,
      bytes,
      sha256,
      revoked: revoked === 1,
      observedAt,
      expiresAt,
    });
  }
  // Check the union before filtering by source, approval or revocation.
  // Withdrawn records still reserve their destinations and archive members.
  if (!validFontSnapshot(rows.map(({ record }) => record)))
    throw new Error("Conflicting font review history");
  return rows;
}
