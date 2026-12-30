import { isDeepStrictEqual } from "node:util";
import type { FontSource } from "@latex-renderer/contracts/font-supply";
import { catalogueKey } from "@latex-renderer/database";
import { unavailable } from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import { debianPreparationView } from "./font-debian-source.js";
import type { FontPreparationPlan } from "./font-preparation.js";

type View = NonNullable<ReturnType<typeof debianPreparationView>>;
export type ReadDebianPackage = (
  signal: AbortSignal,
) => Parameters<View["acquire"]>[1];

export interface DebianReviewOwner {
  source: Parameters<typeof debianPreparationView>[0];
  authorize: Parameters<typeof debianPreparationView>[1];
  pin: FontSource;
  // Independent of the operation, B8 instance, supplied files and B9 store.
  // The authority must retain the latest accepted Release across restarts.
  authority: {
    current():
      | {
          complete: boolean;
          revoked: boolean;
          observedAt: number;
          expiresAt: number;
          date: number;
          releaseSha256: string;
          snapshotSha256: string;
          reviewSha256: string;
          pin: FontSource;
        }
      | undefined;
  };
}

export function debianReviews(owner: DebianReviewOwner, deadline: number) {
  const { source, authority } = owner;
  const pin = structuredClone(owner.pin);
  // Capture one view. Even a successful refresh invalidates this operation.
  const view = debianPreparationView(source, (p) => owner.authorize(p));

  function resolve(selected: FontSource) {
    if (
      !view ||
      owner.source !== source ||
      owner.authority !== authority ||
      !isDeepStrictEqual(owner.pin, pin) ||
      !isDeepStrictEqual(selected, pin)
    )
      return;
    const review = view.reviewed(pin);
    const binding = view.binding(pin);
    const active = authority.current();
    const now = Date.now();
    if (
      !review?.archive ||
      !binding ||
      !active ||
      !Object.is(active.complete, true) ||
      !Object.is(active.revoked, false) ||
      !isDeepStrictEqual(active.pin, pin) ||
      active.date !== binding.date ||
      active.releaseSha256 !== binding.releaseSha256 ||
      active.snapshotSha256 !== binding.snapshotSha256 ||
      active.reviewSha256 !== binding.reviewSha256 ||
      !Number.isSafeInteger(active.observedAt) ||
      active.observedAt < 0 ||
      active.observedAt > now ||
      !Number.isSafeInteger(active.expiresAt) ||
      now >= deadline ||
      deadline > active.expiresAt ||
      deadline > binding.expiresAt
    )
      return;
    const { entry, output } = review;
    const { member, memberSha256, reviewSha256, snapshotSha256 } = binding;
    const { observedAt, expiresAt } = active;
    return {
      review: { ...review, memberSha256, reviewSha256 },
      sourceAuthorizationDigest: sha256Hex(
        JSON.stringify([snapshotSha256, observedAt, expiresAt]),
      ),
      approval: {
        reviewSha256,
        observedAt,
        expiresAt: Math.min(expiresAt, binding.expiresAt),
        supply: { entry, output, member },
      },
    };
  }

  function catalogue(names: readonly string[]) {
    if (!view) return;
    // Keep every match, including other members of the same package. Only
    // the operation's exact pin can satisfy the final acquisition decision.
    const pages = names.map((name) => view.matches(name));
    const active = resolve(pin);
    if (!active) return;
    return {
      pages,
      reviews: new Map([[catalogueKey(pin), active.review]]),
      sourceAuthorizationDigest: active.sourceAuthorizationDigest,
    };
  }

  function acquire(
    plan: FontPreparationPlan,
    read: ReadDebianPackage,
    signal: AbortSignal,
    stillValid: () => boolean,
  ) {
    const file = plan.files[0];
    if (
      !view ||
      plan.policy !== "confirm" ||
      plan.files.length !== 1 ||
      !file ||
      !isDeepStrictEqual(file.entry.source, pin) ||
      !stillValid()
    )
      throw unavailable();
    const recorded = read(signal);
    if (!stillValid()) throw unavailable();
    const { bytes, ...supply } = view.acquire(pin, recorded, signal);
    const active = resolve(pin);
    if (
      !active ||
      !isDeepStrictEqual(active.approval.supply, supply) ||
      !stillValid()
    )
      throw unavailable();
    return bytes;
  }
  return { source: "debian-main" as const, resolve, catalogue, acquire };
}
