import { isDeepStrictEqual } from "node:util";
import { sha256Hex } from "@latex-renderer/shared";
import { fontBlobSchema } from "@latex-renderer/contracts/font-supply";
import { prepareDurableFonts } from "./durable-font-preparation.js";
import { directPreparationInspector } from "./font-preparation-inspector.js";
import type { FontPreparationPlan } from "./font-preparation.js";
import { requireReview, type GoogleFontReview } from "./google-font-review.js";
import { googlePreparationSource } from "./google-fonts.js";

type Owner = Parameters<typeof prepareDurableFonts>[1];
type State = NonNullable<ReturnType<Owner["current"]>>;
type Access = Parameters<
  ReturnType<typeof googlePreparationSource>["forActor"]
>[0];

interface Approval {
  preparationId: string;
  actor: FontPreparationPlan["actor"];
  credentialSha256: string;
  approvedSha256: string;
  expiresAt: number;
  revoked: boolean;
}

// Offline only. The authority must be independent of document observations,
// transport and Worker results. Read the immutable family once by digest.
interface Authority {
  current(): Approval | undefined;
  load(approvedSha256: string):
    | {
        review: GoogleFontReview;
        evidence: ReadonlyMap<string, Buffer>;
      }
    | undefined;
}

type GoogleOwner = Omit<Owner, "attempt" | "inspect" | "current"> & {
  current():
    | (Omit<State, "reviewed" | "sourceAuthorizationDigest"> & {
        credentialSha256: string;
        authorize: Access;
      })
    | undefined;
};

function explicitlyUnrevoked(value: unknown): boolean {
  return value === false;
}

export async function prepareGoogleFonts(
  preparationId: string,
  owner: GoogleOwner,
  authority: Authority,
  workerUid: number,
  signal: AbortSignal,
): ReturnType<typeof prepareDurableFonts> {
  const cancelled = () => signal.aborted;
  if (cancelled()) return "cancelled";
  try {
    const grant = structuredClone(authority.current());
    if (
      !grant ||
      grant.preparationId !== preparationId ||
      !explicitlyUnrevoked(grant.revoked) ||
      !Number.isSafeInteger(grant.expiresAt) ||
      Date.now() >= grant.expiresAt ||
      !fontBlobSchema.shape.sha256.safeParse(grant.credentialSha256).success ||
      !fontBlobSchema.shape.sha256.safeParse(grant.approvedSha256).success
    )
      return "blocked";
    const { approvedSha256, actor } = grant;
    const input = authority.load(approvedSha256);
    if (!input) return "blocked";
    const { forActor, style, metadata } = googlePreparationSource({
      ...input,
      approvedSha256,
    });
    const sourceAuthorizationDigest = sha256Hex(
      JSON.stringify([grant.credentialSha256, approvedSha256, grant.expiresAt]),
    );

    return await prepareDurableFonts(
      preparationId,
      {
        ...owner,
        current() {
          const state = owner.current();
          if (
            !state ||
            state.report.items.length > 64 ||
            state.credentialSha256 !== grant.credentialSha256 ||
            !isDeepStrictEqual(state.actor, actor) ||
            Date.now() >= grant.expiresAt ||
            !isDeepStrictEqual(authority.current(), grant) ||
            state.policy === "automatic" ||
            !state.enabledSources?.includes("google-fonts")
          )
            return;
          const view = forActor(state.authorize, true);
          // Preserve incomplete pages and ambiguity. A single family cannot
          // establish absence of matches from the rest of a catalogue.
          for (const [index, item] of state.report.items.entries()) {
            const page = state.local.requests?.get(index)?.catalogue;
            if (
              page &&
              item.name &&
              !isDeepStrictEqual(page, view.matches(item.name))
            )
              return;
          }
          return {
            ...state,
            sourceAuthorizationDigest,
            reviewed(pin) {
              const row = view.reviewed(pin);
              if (!row) return;
              return {
                ...row,
                reviewSha256: approvedSha256,
                inspection: style(pin).inspection,
              };
            },
          };
        },
        inspect(plan, stop, valid, workspace) {
          const files = plan.files.map(({ entry, reviewSha256 }) => {
            requireReview(reviewSha256 === approvedSha256);
            return style(entry.source);
          });
          const pins = files.map(({ record }) => record.entry.source);
          return directPreparationInspector(workerUid, {
            actor,
            preparationId,
            files,
            async blobs(abort, check, required, total) {
              requireReview(total + metadata.size <= 64 * 1024 ** 2);
              // Each B6 authorization (including retries) replays the entire
              // live plan through the durable owner and its active hold.
              const transfer = forActor((pin) => {
                check();
                if (pins.some((expected) => isDeepStrictEqual(expected, pin)))
                  return "acquire";
              }, true);
              const blobs = await transfer.retrieveBatch(pins, abort);
              check();
              if (!required.has(metadata.sha256)) blobs.delete(metadata.sha256);
              return blobs;
            },
          })(plan, stop, valid, workspace);
        },
      },
      signal,
    );
  } catch {
    return cancelled() ? "cancelled" : "blocked";
  }
}
