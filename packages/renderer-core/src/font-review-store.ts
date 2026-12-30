import { isDeepStrictEqual } from "node:util";
import {
  fontBlobSchema,
  fontSourceSchema,
  maxOfflineFontReviewBytes,
  releaseMetadataSchema,
  type FontInspection,
  type FontSource,
  type ReviewedFontRecord,
} from "@latex-renderer/contracts/font-supply";
import {
  catalogueKey as key,
  checkFontsourcePin,
  requireFontsourceContinuity,
  storedFontReviews,
  type RendererDatabase,
} from "@latex-renderer/database";
import { localFontCatalogue } from "./font-catalogue.js";
import { fontsourceRecord } from "./font-fontsource.js";
import { githubReleaseRecord } from "./font-github-releases.js";

type Provider = "github-releases" | "fontsource";
type Authorize = Parameters<ReturnType<typeof localFontCatalogue>>[0];
type View = ReturnType<ReturnType<typeof localFontCatalogue>>;
type Review = NonNullable<ReturnType<View["reviewed"]>> & {
  reviewSha256: string;
  memberSha256?: string;
};

interface Approval {
  pin: FontSource;
  sha256: string;
  repository?: string;
  repositoryId?: number;
}

export type ExpectedInspection = (
  pin: FontSource,
  reviewSha256: string,
) => { inspection: FontInspection; frameSha256: string } | undefined;

// Trusted local capabilities only. The independent register lists the full
// active set, including reviews missing from a restored database.
interface Authority {
  now(): number;
  current(): { complete: boolean; approvals: readonly Approval[] } | undefined;
  readonly ledger?: {
    readonly sha256: string;
    readonly deadline: number;
    readonly expected: ExpectedInspection;
  };
}

function requireReview(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unavailable font review");
}

export function fontReviewStore(db: RendererDatabase, authority: Authority) {
  function approvals() {
    const current = authority.current();
    requireReview(current?.complete === true);
    const entries = current.approvals;
    requireReview(Array.isArray(current.approvals) && entries.length <= 4096);
    const result = new Map<string, Approval>();
    for (const item of entries) {
      const pin = fontSourceSchema.parse(item.pin);
      const sha256 = fontBlobSchema.shape.sha256.parse(item.sha256);
      requireReview(!result.has(key(pin)));
      if (pin.source === "github-releases") {
        const repository = releaseMetadataSchema.shape.repository.parse(
          item.repository,
        );
        const repositoryId = releaseMetadataSchema.shape.repositoryId.parse(
          item.repositoryId,
        );
        result.set(key(pin), { pin, sha256, repository, repositoryId });
      } else {
        requireReview(pin.source === "fontsource");
        result.set(key(pin), { pin, sha256 });
      }
    }
    return result;
  }

  function verify(bytes: Uint8Array, approval: Approval, now: number) {
    const record =
      approval.repository !== undefined && approval.repositoryId !== undefined
        ? githubReleaseRecord(
            bytes,
            {
              sha256: approval.sha256,
              repository: approval.repository,
              repositoryId: approval.repositoryId,
            },
            now,
          )
        : fontsourceRecord(bytes, approval.sha256, now);
    requireReview(
      record && isDeepStrictEqual(record.entry.source, approval.pin),
    );
    if (approval.pin.source === "fontsource") {
      requireFontsourceContinuity(db.raw);
      checkFontsourcePin(db.raw, record.path, record.entry.original);
    }
    return record;
  }

  function add(input: FontSource, bytes: Uint8Array) {
    requireReview(
      !db.readOnly &&
        db.raw.location() &&
        !db.raw.isTransaction &&
        bytes instanceof Uint8Array &&
        bytes.byteLength <= maxOfflineFontReviewBytes,
    );
    const pin = fontSourceSchema.parse(input);
    const copy = Buffer.from(bytes);
    db.transaction(() => {
      const approval = approvals().get(key(pin));
      requireReview(approval && isDeepStrictEqual(approval.pin, pin));
      verify(copy, approval, authority.now());
      const { source, itemId, version, artifact } = pin;
      const prior = db.raw
        .prepare(
          `SELECT review_sha256,revoked FROM main.font_catalogue_reviews
        WHERE source=? AND item_id=? AND version=?`,
        )
        .get(source, itemId, version);
      if (prior)
        requireReview(
          prior.revoked === 0 && prior.review_sha256 === approval.sha256,
        );
      else
        db.raw
          .prepare(
            `INSERT INTO main.font_catalogue_reviews
        (source,item_id,version,artifact_sha256,artifact_size,review_sha256,review)
        VALUES (?,?,?,?,?,?,?)`,
          )
          .run(
            source,
            itemId,
            version,
            artifact.sha256,
            artifact.size,
            approval.sha256,
            copy,
          );
      storedFontReviews(db.raw);
      requireReview(isDeepStrictEqual(approvals().get(key(pin)), approval));
      verify(copy, approval, authority.now());
    });
  }

  // A trusted local withdrawal must still work after expiry or loss of the
  // independent register. It cannot change any other field or undo itself.
  function revoke(input: FontSource, reviewSha256: string) {
    requireReview(!db.readOnly && db.raw.location() && !db.raw.isTransaction);
    const { source, itemId, version, artifact } = fontSourceSchema.parse(input);
    db.transaction(() => {
      const result = db.raw
        .prepare(
          `UPDATE main.font_catalogue_reviews SET revoked=1
        WHERE source=? AND item_id=? AND version=? AND artifact_sha256=? AND artifact_size=?
        AND review_sha256=? AND revoked=0`,
        )
        .run(
          source,
          itemId,
          version,
          artifact.sha256,
          artifact.size,
          reviewSha256,
        );
      requireReview(result.changes === 1);
    });
  }

  function forActor(
    authorize: Authorize,
    enabledSources: readonly Provider[] = [],
  ) {
    const enabled = new Set<FontSource["source"]>(enabledSources);
    function read<T>(
      select: (
        view: View,
        active: Map<string, Approval>,
        rows: ReturnType<typeof storedFontReviews>,
      ) => T,
    ) {
      try {
        // Use an idle connection to avoid inheriting a stale WAL snapshot.
        // B11 may hold its own write transaction on the same database.
        requireReview(
          db.raw.location() &&
            !db.raw.isTransaction &&
            enabled.size &&
            [...enabled].every(
              (s) => s === "github-releases" || s === "fontsource",
            ),
        );
        const version = () =>
          db.raw.prepare("PRAGMA main.data_version").get()?.data_version;
        const before = version();
        requireReview(typeof before === "number");
        const result = db.readSnapshot(() => {
          const active = approvals();
          const missing = new Set(
            [...active]
              .filter(([, a]) => enabled.has(a.pin.source))
              .map(([id]) => id),
          );
          const now = authority.now();
          requireReview(Number.isSafeInteger(now));
          if (enabled.has("fontsource")) requireFontsourceContinuity(db.raw);
          const records: ReviewedFontRecord[] = [];
          let until = Infinity;
          const rows = storedFontReviews(db.raw);
          for (const row of rows) {
            const pin = row.record.entry.source;
            if (!enabled.has(pin.source) || row.revoked) continue;
            const approval = active.get(key(pin));
            // Only the complete application ledger defines withdrawal by
            // omission. History still reserves paths and archive members.
            // A changed digest for a listed key remains a hard failure.
            if (
              !approval &&
              authority.ledger &&
              pin.source === "github-releases"
            )
              continue;
            requireReview(
              approval &&
                missing.delete(key(pin)) &&
                row.sha256 === approval.sha256,
            );
            records.push(verify(row.bytes, approval, now));
            until = Math.min(until, row.expiresAt);
          }
          requireReview(!missing.size);
          const view = localFontCatalogue({
            records,
            complete: true,
            enabledSources: [...enabled],
          })(authorize);
          const value = select(view, active, rows);
          requireReview(isDeepStrictEqual(active, approvals()));
          const end = authority.now();
          requireReview(Number.isSafeInteger(end) && now <= end && end < until);
          return value;
        });
        if (before === version()) return result;
      } catch {
        return;
      }
    }
    function matches(name: string): ReturnType<View["matches"]> {
      return (
        read((view) => view.matches(name)) ?? { entries: [], complete: false }
      );
    }
    function resolve(
      view: View,
      active: Map<string, Approval>,
      pin: FontSource,
    ): Review | undefined {
      const review = view.reviewed(pin);
      if (!review) return;
      const approval = active.get(key(review.entry.source));
      requireReview(approval);
      if (!review.archive) return { ...review, reviewSha256: approval.sha256 };
      const member = view.repairBinding(review.entry.source)?.member;
      requireReview(member);
      return {
        ...review,
        reviewSha256: approval.sha256,
        memberSha256: member,
      };
    }
    function reviewed(pin: FontSource): Review | undefined {
      return read((view, active) => resolve(view, active, pin));
    }
    // Private B11 input only. The actor view and independent approval must
    // succeed in the same snapshot before revealing a literal ZIP member.
    function release(pin: FontSource) {
      if (pin.source !== "github-releases") return;
      return read((view, active, rows) => {
        const review = resolve(view, active, pin);
        if (!review) return;
        const row = rows.find(
          (r) =>
            !r.revoked &&
            r.sha256 === review.reviewSha256 &&
            isDeepStrictEqual(r.record.entry.source, pin),
        );
        requireReview(row);
        const {
          observedAt,
          expiresAt,
          record: { member },
        } = row;
        const { entry, output, reviewSha256 } = review;
        return {
          review,
          approval: {
            reviewSha256,
            observedAt,
            expiresAt,
            supply: { entry, output, member },
          },
        };
      });
    }
    // Keep all matches and acquisition decisions for one synchronous B11
    // refresh in the same WAL snapshot. Never cache this across refreshes.
    function releaseCatalogue(names: readonly string[], deadline: number) {
      if (
        names.length > 64 ||
        enabled.size !== 1 ||
        !enabled.has("github-releases")
      )
        return;
      return read((view, active, rows) => {
        const pages = names.map((name) => view.matches(name));
        const pins = new Set(
          pages.flatMap((page) =>
            page.entries.map((entry) => key(entry.source)),
          ),
        );
        const reviews = new Map<string, Review>();
        for (const row of rows) {
          const pin = row.record.entry.source;
          if (row.revoked || row.expiresAt < deadline || !pins.has(key(pin)))
            continue;
          const review = resolve(view, active, pin);
          if (review) reviews.set(key(pin), review);
        }
        return { pages, reviews };
      });
    }
    return { matches, reviewed, release, releaseCatalogue };
  }
  return { add, revoke, forActor };
}
