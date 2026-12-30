import {
  fontPackEvidenceSchema,
  fontSourceSchema,
  idleFontUpdateState,
  officialFontPackManifestSchema,
  officialFontPackRefSchema,
  type FontPackEvidence,
  type FontSource,
  type OfficialFontPackManifest,
} from "@latex-renderer/contracts/font-supply";
import {
  FontUpdates,
  reconcileFontUpdate,
  withFontUpdateOwner,
  type FontRetryReview,
  type FontUpdateAttempt,
  type RendererDatabase,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import type { localFontCatalogue } from "./font-catalogue.js";
import type { fontReviewStore } from "./font-review-store.js";

interface Storage {
  database: RendererDatabase;
  root: string;
}

type Candidate = Omit<
  Extract<FontUpdateAttempt, { type: "automatic-apply" }>,
  "type"
> & {
  priority: "normal" | "security";
};

type Review =
  | { catalogue: ReturnType<ReturnType<typeof localFontCatalogue>> }
  | { store: ReturnType<ReturnType<typeof fontReviewStore>["forActor"]> }
  | { evidence: FontPackEvidence; files: OfficialFontPackManifest["files"] };

type Grant = Candidate &
  Review & {
    observedAt: number;
    expiresAt: number;
    revoked: boolean;
  };

type RetryGrant = FontRetryReview & Review & { revoked: boolean };

function requireAdmission(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid or stale scheduled font update");
}

function parsePin(pin: Candidate["pin"]) {
  return "source" in pin
    ? fontSourceSchema.parse(pin)
    : officialFontPackRefSchema.parse(pin);
}

function reviewedSource(grant: Grant | RetryGrant, pin: FontSource) {
  if (pin.source === "github-releases" || pin.source === "fontsource") {
    // The durable actor view needs its own idle connection to the same DB.
    requireAdmission("store" in grant);
    const reviewed = grant.store.reviewed(pin);
    requireAdmission(reviewed?.reviewSha256 === grant.reviewSha256);
    return reviewed;
  }
  requireAdmission("catalogue" in grant);
  const reviewed = grant.catalogue.reviewed(pin);
  requireAdmission(
    grant.catalogue.repairBinding(pin)?.review === grant.reviewSha256,
  );
  return reviewed;
}

function checkReview(grant: Grant | RetryGrant, pin: Candidate["pin"]) {
  if ("source" in pin) {
    const reviewed = reviewedSource(grant, pin);
    requireAdmission(
      grant.packFilesSha256 === null &&
        reviewed?.entry.license?.basis === "review" &&
        reviewed.entry.license.rights.privateUse === "allow",
    );
    return;
  }
  requireAdmission("evidence" in grant);
  const evidence = fontPackEvidenceSchema.parse(grant.evidence);
  const files = officialFontPackManifestSchema.shape.files.parse(grant.files);
  requireAdmission(
    sha256Hex(JSON.stringify(evidence)) === grant.reviewSha256 &&
      JSON.stringify(evidence.releases.at(-1)?.pin.subject) ===
        JSON.stringify(pin) &&
      evidence.filesSha256 === grant.packFilesSha256 &&
      evidence.filesSha256 === sha256Hex(JSON.stringify(files)),
  );
  return files;
}

function scheduledCheck(state: unknown) {
  const event = idleFontUpdateState(state)?.refreshEvents.at(-1);
  requireAdmission(event?.result === "success");
  return {
    operationId: "updop_font_" + event.id,
    refreshedAt: Date.parse(event.at),
  };
}

// Internal only. Cutover can interrupt us even after a successful state read.
// Work must join all local tasks, including cleanup on error, before settling.
export async function admitScheduledFontUpdate(
  {
    database: db,
    root,
    updateManager,
  }: Storage & {
    updateManager?: { state(): Promise<unknown> };
  },
  input: Candidate,
  current: () => Grant | undefined,
  work: (
    id: string,
    checkOwner: () => void,
    checkApplication: () => Promise<void>,
  ) => Promise<void>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  requireAdmission(updateManager && typeof work === "function");
  const candidate = structuredClone(input);
  let refreshedAt: number;
  const fresh = (now: number) =>
    refreshedAt <= now && now - refreshedAt < 86400000;
  return withFontUpdateOwner(
    db,
    root,
    async () => {
      signal?.throwIfAborted();
      const check = scheduledCheck(await updateManager.state());
      refreshedAt = check.refreshedAt;
      requireAdmission(
        candidate.operationId === check.operationId && fresh(Date.now()),
      );
      return { ...candidate, type: "automatic-apply" as const };
    },
    (id, startedAt, grantId, directoryId) => {
      signal?.throwIfAborted();
      const grant = current();
      requireAdmission(grant);
      const { ownerId, securityVersion, targetId, revision, reviewSha256 } =
        candidate;
      const pin = parsePin(candidate.pin);
      requireAdmission(
        candidate.priority === "normal" &&
          grant.priority === "normal" &&
          candidate.operationId === grantId &&
          grant.operationId === grantId &&
          grant.ownerId === ownerId &&
          grant.securityVersion === securityVersion &&
          grant.targetId === targetId &&
          grant.revision === revision &&
          grant.reviewSha256 === reviewSha256 &&
          grant.packFilesSha256 === candidate.packFilesSha256 &&
          JSON.stringify(parsePin(grant.pin)) === JSON.stringify(pin),
      );
      const files = checkReview(grant, pin);
      signal?.throwIfAborted();
      const now = Date.now();
      requireAdmission(
        fresh(now) &&
          Object.is(grant.revoked, false) &&
          Number.isSafeInteger(grant.observedAt) &&
          Number.isSafeInteger(grant.expiresAt) &&
          grant.observedAt <= now &&
          now < grant.expiresAt,
      );
      // The owner has checked the actor, target, review binding and unused
      // refresh in this same write transaction. Only its full ID is durable.
      new FontUpdates(db.raw).start(
        targetId,
        revision,
        {
          id,
          directoryId,
          type: "automatic-apply",
          priority: "normal",
          pin,
          ...(files ? { files } : {}),
        },
        startedAt,
      );
      return id;
    },
    async (id, checkOwner) => {
      const check = () => {
        signal?.throwIfAborted();
        checkOwner();
        requireAdmission(fresh(Date.now()));
      };
      await work(id, check, async () => {
        check();
        const latest = scheduledCheck(await updateManager.state());
        requireAdmission(
          latest.operationId === candidate.operationId &&
            latest.refreshedAt === refreshedAt,
        );
        check();
      });
      return id;
    },
  );
}

// Startup omits the ID. A lost acknowledgement must name the exact storage
// ID even if another operation has started since. This never starts a retry.
export function reconcileScheduledFontUpdate(
  { database, root }: Storage,
  current: (targetId: number) => RetryGrant | "denied" | undefined,
  expectedId?: string,
): ReturnType<typeof reconcileFontUpdate> {
  return reconcileFontUpdate(
    database,
    root,
    (targetId) => {
      const grant = current(targetId);
      if (grant === undefined || grant === "denied") return grant;
      if (Object.is(grant.revoked, true)) return "denied";
      requireAdmission(Object.is(grant.revoked, false));
      checkReview(grant, parsePin(grant.pin));
      return grant;
    },
    expectedId,
  );
}
