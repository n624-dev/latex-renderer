import { isDeepStrictEqual } from "node:util";
import {
  fontInspectionSchema,
  type FontSource,
} from "@latex-renderer/contracts/font-supply";
import {
  assertUserStorageQuota,
  catalogueKey,
  type RendererDatabase,
} from "@latex-renderer/database";
import {
  fontSupplyAdmission,
  fontSupplyIdentity,
  fontSupplyPrincipal,
  hasFontPreparationHold,
  issueFontSupply,
  unavailable,
  type FontSupplyOwner,
} from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import {
  preparationAuthorization,
  prepareDurableFonts,
  type Observations,
  type PreparationStorage,
} from "./durable-font-preparation.js";
import {
  debianReviews,
  type DebianReviewOwner,
  type ReadDebianPackage,
} from "./font-debian-review.js";
import { fontContentBudget } from "./font-pack-inventory.js";
import { matchesSupplyInspection } from "./font-preparation-staging.js";
import {
  fontPreparationDigest,
  planFor,
  type FontPreparationPlan,
  type FontPreparationSnapshot,
} from "./font-preparation.js";
import { bundledFontReviews } from "./font-review-ledger.js";
import {
  fontReviewStore,
  type ExpectedInspection,
} from "./font-review-store.js";
import { dispatchApprovedFontSupply } from "./font-supply-dispatch.js";

type Grant = NonNullable<ReturnType<FontSupplyOwner["current"]>>;
type ReviewStore = ReturnType<typeof fontReviewStore>;

// Each service has its own authenticated operation and protected review
// inputs. None of these fields can be read from a slot or a receipt.
interface SupplyPreparation extends PreparationStorage {
  preparationId: string;
  grant: Pick<
    Grant,
    "userId" | "credential" | "securityVersion" | "deadline" | "generation"
  >;
  expected?: ExpectedInspection;
  // Reauthenticate this grant, document and operation lease on every read.
  current(): Omit<Observations, "reviewed" | "credentialDigest"> | undefined;
}

interface ReleaseOperation extends SupplyPreparation {
  reviews: RendererDatabase;
  authorize: Parameters<ReviewStore["forActor"]>[0];
}

export interface ReleasePreparation extends ReleaseOperation {
  register?: never;
  expected?: never;
}

export interface DirectReleasePreparation extends ReleaseOperation {
  register: Parameters<typeof fontReviewStore>[1];
  expected: ExpectedInspection;
}

export type DebianPreparation = SupplyPreparation &
  DebianReviewOwner & {
    expected: ExpectedInspection;
  };

// Only the offline projection can use an operation digest. It cannot
// issue supply claims, acquire bytes or authorize registration.
export type RemoteReview = Omit<ReleasePreparation, "grant"> & {
  grant: Omit<ReleasePreparation["grant"], "credential"> & {
    credential: { type: "user"; remoteDigest: string };
  };
};

// The Worker sees only the operation-specific Web digest. The dispatch
// verifies its short-lived session proof independently on each transition.
export type WebReview = Omit<ReleasePreparation, "grant"> & {
  grant: Omit<ReleasePreparation["grant"], "credential"> & {
    credential: { type: "user"; webDigest: string };
  };
};
type OfflineReview = RemoteReview | WebReview;

function bundledReleaseReviews(owner: ReleasePreparation | OfflineReview) {
  if ("register" in owner || "expected" in owner) return;
  const pair = bundledFontReviews(owner.grant.deadline);
  if (pair) return releaseReviews(owner, pair);
}

function releaseReviews(
  owner: ReleaseOperation | OfflineReview,
  proof: Pick<DirectReleasePreparation, "register" | "expected">,
) {
  const { reviews, db } = owner;
  const { register } = proof;
  const { ledger } = register;
  const view = fontReviewStore(reviews, register).forActor(
    (pin) => owner.authorize(pin),
    ["github-releases"],
  );
  return {
    source: "github-releases" as const,
    expected: (pin: FontSource, digest: string) =>
      ledger ? ledger.expected(pin, digest) : proof.expected(pin, digest),
    resolve: view.release,
    catalogue(names: readonly string[], deadline: number) {
      if (
        owner.reviews !== reviews ||
        proof.register !== register ||
        reviews.raw.location() !== db.raw.location()
      )
        return;
      if (
        ledger &&
        ("register" in owner ||
          "expected" in owner ||
          ledger.deadline !== deadline ||
          ledger.expected !== proof.expected)
      )
        return;
      const snapshot = view.releaseCatalogue(names, deadline);
      if (!snapshot || !ledger) return snapshot;
      return { ...snapshot, sourceAuthorizationDigest: ledger.sha256 };
    },
  };
}

type Reviews =
  ReturnType<typeof releaseReviews> | ReturnType<typeof debianReviews>;

function reviewContext(
  owner: SupplyPreparation | OfflineReview,
  view: Reviews,
) {
  const {
    db,
    preparationId,
    storageRoot,
    maxUserStorageBytes,
    minFreeStorageBytes,
  } = owner;
  const grant = structuredClone(owner.grant);

  function current(): Observations | undefined {
    const s = owner.current();
    if (
      !s ||
      owner.db !== db ||
      owner.preparationId !== preparationId ||
      owner.storageRoot !== storageRoot ||
      owner.maxUserStorageBytes !== maxUserStorageBytes ||
      owner.minFreeStorageBytes !== minFreeStorageBytes ||
      !isDeepStrictEqual(grant, owner.grant) ||
      s.enabledSources?.length !== 1 ||
      s.enabledSources[0] !== view.source ||
      (view.source === "github-releases" &&
        s.sourceAuthorizationDigest !== undefined) ||
      (view.source === "debian-main" &&
        s.policy !== undefined &&
        s.policy !== "confirm") ||
      s.actor.userId !== grant.userId ||
      s.actor.type !== grant.credential.type ||
      (grant.credential.type === "service_account" &&
        grant.credential.id !== s.actor.id) ||
      s.report.items.length > 64
    )
      return;
    const { credential } = grant;
    let identity;
    if ("remoteDigest" in credential || "webDigest" in credential) {
      const web = "webDigest" in credential;
      const operationDigest = web
        ? credential.webDigest
        : credential.remoteDigest;
      if (
        view.source !== "github-releases" ||
        !/^[a-f0-9]{64}$/.test(operationDigest) ||
        s.actor.id !== grant.userId ||
        s.scope !== "private" ||
        !Object.is(s.thirdParty, false) ||
        s.policy !== "confirm"
      )
        return;
      fontSupplyPrincipal(db, { ...grant, fromDocument: true });
      identity = [web ? "web" : "remote", operationDigest];
    } else {
      identity = fontSupplyIdentity(
        db,
        { ...grant, credential, fromDocument: true },
        false,
        [...s.scopes],
      ).identity;
    }
    const catalogueSnapshot = view.catalogue(
      s.report.items.map((item) => item.name ?? ""),
      grant.deadline,
    );
    if (!catalogueSnapshot) return;
    const requests = new Map(s.local.requests);
    for (const [i, catalogue] of catalogueSnapshot.pages.entries()) {
      const prior = requests.get(i);
      if (prior?.catalogue && !isDeepStrictEqual(prior.catalogue, catalogue))
        return;
      requests.set(i, { ...prior, catalogue });
    }
    const digest =
      "sourceAuthorizationDigest" in catalogueSnapshot
        ? catalogueSnapshot.sourceAuthorizationDigest
        : undefined;
    if (
      view.source === "debian-main" &&
      (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest))
    )
      return;
    return {
      ...s,
      ...(typeof digest === "string" && {
        sourceAuthorizationDigest: digest,
      }),
      credentialDigest: sha256Hex(
        JSON.stringify([identity, grant.generation, grant.deadline]),
      ),
      local: { ...s.local, requests },
      reviewed(pin) {
        const review = catalogueSnapshot.reviews.get(catalogueKey(pin));
        if (!review || !isDeepStrictEqual(review.entry.source, pin)) return;
        const { reviewSha256 } = review;
        let expected;
        try {
          const copy = structuredClone(pin);
          expected =
            view.source === "github-releases"
              ? view.expected(copy, reviewSha256)
              : owner.expected?.(copy, reviewSha256);
        } catch {
          return;
        }
        if (!expected?.frameSha256) return;
        const parsed = fontInspectionSchema.safeParse(expected.inspection);
        if (!parsed.success) return;
        const inspection = parsed.data;
        if (!matchesSupplyInspection(review, review.archive, inspection))
          return;
        return { ...review, inspection, frameSha256: expected.frameSha256 };
      },
    };
  }

  return { current };
}

function supplyContext(owner: SupplyPreparation, view: Reviews) {
  const grant = structuredClone(owner.grant);
  if ("remoteDigest" in grant.credential) throw unavailable();
  const { current } = reviewContext(owner, view);
  function inspectionOwner(
    index: number,
    livePlan: () => FontPreparationPlan | undefined,
  ): FontSupplyOwner {
    let selected: FontSource | undefined;
    return {
      current() {
        selected = undefined;
        const plan = livePlan();
        const file = plan?.files[index];
        if (!plan || !file || !Number.isInteger(index)) return;
        const active = view.resolve(file.entry.source);
        if (!active) return;
        const { inspection, frameSha256, ...review } = file;
        if (
          !inspection ||
          !frameSha256 ||
          !isDeepStrictEqual(active.review, review)
        )
          return;
        selected = file.entry.source;
        return {
          ...grant,
          rendering: false,
          fromDocument: true,
          operationId: `b11-${fontPreparationDigest(plan)}-${index}`,
          selection: active.approval,
        };
      },
      approved() {
        return selected && view.resolve(selected)?.approval;
      },
    };
  }
  return { current, inspectionOwner };
}

// Both services open their own ledger instance. This projection stays valid
// across the staging-to-ready transition. Only the store owns the quota hold.
export function offlineReleaseReview(
  owner: ReleasePreparation | OfflineReview,
) {
  const view = bundledReleaseReviews(owner);
  if (!view) throw unavailable();
  const context = reviewContext(owner, view);
  return {
    current: context.current,
    snapshot: () => reviewedSnapshot(owner, context),
  };
}

function reviewedSnapshot(
  owner: SupplyPreparation | OfflineReview,
  context: ReturnType<typeof reviewContext>,
): FontPreparationSnapshot | undefined {
  const s = context.current();
  if (!s) return;
  const authorizationDigest = preparationAuthorization(owner, s, true);
  if (!authorizationDigest) return;
  return {
    ...s,
    authorizationDigest,
    remainingBytes: s.remainingBytes ?? Number.MAX_SAFE_INTEGER,
  };
}

// Worker-side entry after independent operation and resource admission.
// Recompute the plan with the already charged hold. No access to API state.
export function releasePreparationAdmission(
  owner: ReleasePreparation,
  index: number,
  claimId: string,
  signal: AbortSignal,
): ReturnType<typeof fontSupplyAdmission> {
  const view = bundledReleaseReviews(owner);
  if (!view)
    return fontSupplyAdmission(
      owner.db,
      { current: () => undefined, approved: () => undefined },
      claimId,
      signal,
    );
  return supplyAdmission(owner, view, index, claimId, signal);
}

// Direct fixtures only. Never fall back to caller approvals on ledger failure.
export function directReleasePreparationAdmission(
  owner: DirectReleasePreparation,
  index: number,
  claimId: string,
  signal: AbortSignal,
): ReturnType<typeof fontSupplyAdmission> {
  return supplyAdmission(
    owner,
    releaseReviews(owner, owner),
    index,
    claimId,
    signal,
  );
}

export function debianPreparationAdmission(
  owner: DebianPreparation,
  claimId: string,
  signal: AbortSignal,
): ReturnType<typeof fontSupplyAdmission> {
  return supplyAdmission(
    owner,
    debianReviews(owner, owner.grant.deadline),
    0,
    claimId,
    signal,
  );
}

function supplyAdmission(
  owner: SupplyPreparation,
  view: Reviews,
  index: number,
  claimId: string,
  signal: AbortSignal,
) {
  const { db, preparationId } = owner;
  const context = supplyContext(owner, view);
  const inspection = context.inspectionOwner(index, () => {
    const snapshot = reviewedSnapshot(owner, context);
    const plan = snapshot && planFor(preparationId, snapshot);
    if (
      !plan ||
      !hasFontPreparationHold(
        db,
        preparationId,
        fontPreparationDigest(plan),
        plan.actor.userId,
        plan.charge,
      )
    )
      return;
    assertUserStorageQuota(db, plan.actor.userId, owner.maxUserStorageBytes, 0);
    return plan;
  });
  return fontSupplyAdmission(db, inspection, claimId, signal);
}

// Bound distinct content before reading the first opaque artifact. The archive
// itself is transient. Only B1 registration roles reach the store.
function suppliedBatch(
  plan: FontPreparationPlan,
  source: ReadonlyMap<string, Buffer>,
  acquire?: () => Buffer,
) {
  const { record: count, required: sizes } = fontContentBudget();
  const required = new Set<string>();
  const documents = new Set<string>();
  const archives = new Set(
    plan.files
      .filter((file) => file.archive)
      .map((file) => file.entry.source.artifact.sha256),
  );
  for (const { entry, inspection, output, chargedBytes } of plan.files) {
    if (!entry.license || !inspection) throw unavailable();
    const { licenseText, evidence, documents: docs } = entry.license;
    count(entry.source.artifact);
    if (!acquire) required.add(entry.source.artifact.sha256);
    const proof = [licenseText, evidence, ...docs.map((d) => d.blob)];
    const registration = fontContentBudget();
    for (const blob of [
      entry.original,
      output,
      ...proof,
      ...(inspection.unpack ? [inspection.unpack.options] : []),
    ]) {
      if (archives.has(blob.sha256)) throw unavailable();
      count(blob);
      registration.record(blob);
    }
    if (registration.total() > chargedBytes) throw unavailable();
    for (const doc of proof) {
      required.add(doc.sha256);
      documents.add(doc.sha256);
    }
  }
  if (source.size !== required.size) throw unavailable();
  const inputs = new Map<string, Buffer>();
  const blobs = new Map<string, Buffer>();
  for (const hash of required) {
    const bytes = source.get(hash);
    if (
      !Buffer.isBuffer(bytes) ||
      bytes.length !== sizes.get(hash) ||
      sha256Hex(bytes) !== hash
    )
      throw unavailable();
    inputs.set(hash, bytes);
    if (documents.has(hash)) blobs.set(hash, bytes);
  }
  if (acquire) {
    const [hash] = archives;
    if (!hash || archives.size !== 1 || plan.files.length !== 1)
      throw unavailable();
    inputs.set(hash, acquire());
  }
  return { inputs, blobs };
}

// Internal API entry. The authenticated channel carries only a UUID to
// the corresponding independently authorized inspection on the Worker.
interface Supply {
  workerUid: number;
  blobs: ReadonlyMap<string, Buffer>;
  deliverClaim(claimId: string): boolean;
}

export async function prepareReleaseFonts(
  owner: ReleasePreparation,
  supply: Supply,
  signal: AbortSignal,
): ReturnType<typeof prepareDurableFonts> {
  if (signal.aborted) return "cancelled";
  const view = bundledReleaseReviews(owner);
  if (!view) return "blocked";
  return prepareSupply(owner, view, supply, signal);
}

// Direct fixtures only, paired with directReleasePreparationAdmission.
export function prepareDirectReleaseFonts(
  owner: DirectReleasePreparation,
  supply: Supply,
  signal: AbortSignal,
): ReturnType<typeof prepareDurableFonts> {
  return prepareSupply(owner, releaseReviews(owner, owner), supply, signal);
}

export async function prepareDebianFonts(
  owner: DebianPreparation,
  supply: Supply & { readPackage: ReadDebianPackage },
  signal: AbortSignal,
): ReturnType<typeof prepareDurableFonts> {
  if (signal.aborted) return "cancelled";
  try {
    if (
      typeof supply.readPackage !== "function" ||
      typeof supply.deliverClaim !== "function" ||
      !Number.isSafeInteger(supply.workerUid) ||
      supply.workerUid <= 0
    )
      return "blocked";
    const view = debianReviews(owner, owner.grant.deadline);
    return await prepareSupply(
      owner,
      view,
      supply,
      signal,
      (plan, stop, valid) =>
        view.acquire(plan, (abort) => supply.readPackage(abort), stop, valid),
    );
  } catch {
    return "blocked";
  }
}

function prepareSupply(
  owner: SupplyPreparation,
  view: Reviews,
  supply: Supply,
  signal: AbortSignal,
  acquire?: (
    plan: FontPreparationPlan,
    signal: AbortSignal,
    stillValid: () => boolean,
  ) => Buffer,
) {
  const { db, preparationId } = owner;
  const { workerUid } = supply;
  const context = supplyContext(owner, view);
  return prepareDurableFonts(
    preparationId,
    {
      ...owner,
      current: context.current,
      async inspect(plan, stop, stillValid, workspace) {
        if (!stillValid()) throw unavailable();
        const { inputs, blobs } = suppliedBatch(
          plan,
          supply.blobs,
          acquire && (() => acquire(plan, stop, stillValid)),
        );
        const files = [];
        for (const [index, file] of plan.files.entries()) {
          const input = inputs.get(file.entry.source.artifact.sha256);
          if (!input || !stillValid()) throw unavailable();
          const inspection = context.inspectionOwner(index, () =>
            stillValid() ? plan : undefined,
          );
          const permit = issueFontSupply(db, inspection, stop);
          try {
            if (!Object.is(supply.deliverClaim(permit.claimId), true))
              throw unavailable();
          } catch (error) {
            permit.revoke();
            throw error;
          }
          const result = await dispatchApprovedFontSupply(
            {
              ...workspace,
              workerUid,
              minFreeStorageBytes: owner.minFreeStorageBytes ?? 0,
            },
            permit,
            input,
          );
          const member = "member" in result ? result.member : null;
          const { originalBytes, bytes, optionsBytes } = result;
          const frame = "frame" in result ? result.frame : undefined;
          if (
            !stillValid() ||
            !Buffer.isBuffer(frame) ||
            sha256Hex(frame) !== file.frameSha256 ||
            result.reviewSha256 !== file.reviewSha256 ||
            !isDeepStrictEqual(result.inspection, file.inspection) ||
            (file.archive
              ? !member ||
                sha256Hex(JSON.stringify(member)) !== file.memberSha256
              : member !== null)
          )
            throw unavailable();
          blobs.set(file.entry.original.sha256, originalBytes);
          blobs.set(file.output.sha256, bytes);
          const options = result.inspection.unpack?.options;
          if (options) {
            if (
              !optionsBytes ||
              optionsBytes.length !== options.size ||
              sha256Hex(optionsBytes) !== options.sha256
            )
              throw unavailable();
            blobs.set(options.sha256, optionsBytes);
          } else if (optionsBytes !== null) throw unavailable();
          files.push({ inspection: result.inspection, frame, member });
        }
        return { files, blobs };
      },
    },
    signal,
  );
}
