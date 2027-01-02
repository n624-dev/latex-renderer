import {
  fontSourceSchema,
  idleFontUpdateState,
  type FontSource,
} from "@latex-renderer/contracts/font-supply";
import {
  FontUpdates,
  isFamilyItem,
  reconcileFontUpdate,
  withFontUpdateOwner,
  type FontRetryReview,
  type FontUpdateAttempt,
  type RendererDatabase,
} from "@latex-renderer/database";
import type { localFontCatalogue } from "./font-catalogue.js";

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

type Review = { catalogue: ReturnType<ReturnType<typeof localFontCatalogue>> };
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

function checkSource(grant: Grant | RetryGrant, pin: FontSource) {
  requireAdmission(
    grant.catalogue.reviewed(pin) &&
      grant.catalogue.repairBinding(pin)?.review === grant.reviewSha256,
  );
}

export function scheduledCheck(state: unknown) {
  const idle = idleFontUpdateState(state);
  const event = idle?.refreshEvents.at(-1);
  requireAdmission(idle && event?.result === "success");
  return {
    slotId: idle.updater.selectedSlotId,
    operationId: "updop_font_" + event.id,
    refreshedAt: Date.parse(event.at),
  };
}

// Internal only. Cutover can interrupt us even after a successful state read.
// Work must join all local tasks, including cleanup on error, before settling.
type Manager = Storage & { updateManager?: { state(): Promise<unknown> } };
type Work = (
  id: string,
  checkOwner: () => void,
  checkApplication: () => Promise<void>,
) => Promise<void>;

export function admitScheduledFontUpdate(
  storage: Manager,
  input: Candidate,
  current: () => Grant | undefined,
  work: Work,
  signal?: AbortSignal,
) {
  return runScheduled<Grant>(
    storage,
    input,
    current,
    checkSource,
    work,
    signal,
  );
}

export type FamilyGrant = Omit<Grant, "catalogue">;

// A whole group binds the ordered inspections and individual source pins.
// Keep the legacy catalogue check mandatory for single-file admissions.
export function admitScheduledFamily(
  storage: Manager,
  input: Candidate,
  current: () => FamilyGrant | undefined,
  verify: () => void,
  work: Work,
  signal: AbortSignal,
) {
  return runScheduled(
    storage,
    input,
    current,
    (grant, pin) => {
      requireAdmission(
        isFamilyItem(pin.itemId) && grant.reviewSha256 === pin.artifact.sha256,
      );
      verify();
    },
    work,
    signal,
  );
}

async function runScheduled<T extends FamilyGrant>(
  { database: db, root, updateManager }: Manager,
  input: Candidate,
  current: () => T | undefined,
  verify: (grant: T, pin: FontSource) => void,
  work: Work,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  requireAdmission(updateManager && typeof work === "function");
  const candidate = structuredClone(input);
  let refreshedAt: number;
  let slotId: string;
  const fresh = (now: number) =>
    refreshedAt <= now && now - refreshedAt < 86400000;
  return withFontUpdateOwner(
    db,
    root,
    async () => {
      signal?.throwIfAborted();
      const check = scheduledCheck(await updateManager.state());
      refreshedAt = check.refreshedAt;
      slotId = check.slotId;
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
      const pin = fontSourceSchema.parse(candidate.pin);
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
          JSON.stringify(fontSourceSchema.parse(grant.pin)) ===
            JSON.stringify(pin),
      );
      verify(grant, pin);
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
            latest.refreshedAt === refreshedAt &&
            latest.slotId === slotId,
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
      checkSource(grant, fontSourceSchema.parse(grant.pin));
      return grant;
    },
    expectedId,
  );
}
