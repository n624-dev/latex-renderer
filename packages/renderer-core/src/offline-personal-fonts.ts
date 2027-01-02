import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { FontCheckRequest } from "@latex-renderer/contracts";
import { personalFontRequest } from "@latex-renderer/contracts/font-preparation";
import { requestSignal, type RendererDatabase } from "@latex-renderer/database";
import {
  personalConnection,
  readPersonalPreparationCommit,
  type PersonalRegistration,
  unavailable as unavailableRegistration,
} from "@latex-renderer/database/font-handoff";
import { AppError, sha256Hex } from "@latex-renderer/shared";
import { fontDocument } from "./font-check.js";
import {
  type FontPreparationSnapshot,
  fontPreparationDigest,
} from "./font-preparation.js";
import { preparationInputDigest } from "./font-preparation-observations.js";
import { createFontPreparationViews } from "./font-preparation-view.js";
import { bindPersonalFontPreparation } from "./personal-font-preparation.js";
import type { RendererSourceStore } from "./source-store.js";

type Issue = Parameters<
  ReturnType<typeof createFontPreparationViews>["issue"]
>[0];
type Identity = NonNullable<ReturnType<Issue["authenticate"]>> & {
  securityVersion: number;
} & ({ kind: "web" } | { kind: "render"; accountVersion: number });

type Boundary = Issue["boundary"];
type Observation = {
  preparationId: string;
  ownerUserId: string;
  snapshot: FontPreparationSnapshot & { deadline: number };
};
type RegistrationSource = {
  apiId: string;
  apiEpoch: string;
  receiptExpiresAt: number;
  currentLocked(publishing: boolean): Observation | undefined;
  register(
    registration: PersonalRegistration,
    ...args: Parameters<Boundary["attempt"]>
  ): Promise<void>;
};
export interface OfflinePersonalFontSupply {
  capacity: number;
  open(
    input: FontCheckRequest,
    preparationId: string,
    actor: Identity["actor"],
    issuer: {
      kind: "web" | "render";
      operationId: string;
      connectionId: string;
      credentialId: string;
      userSecurityVersion: number;
    },
  ): Pick<Boundary, "claim"> & {
    current(): Observation | undefined;
  } & (Pick<Boundary, "attempt"> | RegistrationSource);
}

function referenceHash(reference: string) {
  return sha256Hex("personal-font/v1:" + reference);
}

export function createOfflinePersonalFonts(
  db: RendererDatabase,
  sources: RendererSourceStore,
  supply: OfflinePersonalFontSupply,
) {
  const views = createFontPreparationViews({ capacity: supply.capacity });
  const unavailable = { status: "stopped", reason: "unavailable" } as const;

  async function preview(
    input: FontCheckRequest,
    authenticate: () => Identity,
    signal: AbortSignal,
  ) {
    try {
      if (db.raw.isTransaction) return unavailable;
      const owner = authenticate();
      const document = fontDocument(db, sources, owner.actor, input);
      if (
        signal.aborted ||
        document.source.owner_user_id !== owner.actor.userId
      )
        return unavailable;
      const issuedAt = Date.now();
      const preparationId = randomUUID();
      const operationId = randomUUID();
      const { actor, credentialId, kind, securityVersion } = owner;
      if ((kind === "web") !== (actor.type === "user")) return unavailable;
      const connectionId = personalConnection(operationId, kind, credentialId);
      const source = supply.open(
        structuredClone(input),
        preparationId,
        {
          ...owner.actor,
        },
        {
          kind,
          operationId,
          connectionId,
          credentialId,
          userSecurityVersion: securityVersion,
        },
      );
      let observation = source.current();
      if (!observation) return unavailable;
      const expiresAt = observation.snapshot.deadline;
      if (observation.snapshot.policy === "manual")
        return { status: "stopped", reason: "manual" } as const;

      // The same observation must pass both the personal check and the planner.
      function read() {
        if (!observation || observation.preparationId !== preparationId) return;
        const { snapshot, ownerUserId } = observation;
        const policy = snapshot.policy ?? "confirm";
        if (snapshot.deadline !== expiresAt || policy !== "confirm") return;
        return {
          input,
          ownerUserId,
          actor: snapshot.actor,
          scope: snapshot.scope,
          thirdParty: snapshot.thirdParty,
          engine: snapshot.report.engine,
          selected: snapshot.selected,
          policy,
        } as const;
      }
      const binding = bindPersonalFontPreparation(
        db,
        sources,
        read,
        () => {
          const current = authenticate();
          if (isDeepStrictEqual(owner, current)) return current.actor;
        },
        (live) => {
          if (!observation || !isDeepStrictEqual(document, live)) return false;
          const { snapshot } = observation;
          const faces = snapshot.selected.reduce(
            (sum, file) =>
              sum + db.fonts.inspect(owner.actor.userId, file.id).faces.length,
            0,
          );
          return (
            (snapshot.selectedFaceCount ?? 0) === faces &&
            snapshot.inputDigest ===
              preparationInputDigest(input, live, snapshot)
          );
        },
      );
      let publishing = false;
      let admitted = false;
      const view: Awaited<ReturnType<typeof views.issue>> = await views.issue({
        preparationId,
        expiresAt,
        authenticate,
        signal,
        boundary: {
          current() {
            if (db.raw.isTransaction) {
              if (
                !admitted ||
                !db.inWriteTransaction ||
                !("register" in source)
              )
                return;
              observation = source.currentLocked(publishing);
            } else observation = source.current();
            if (!observation || Date.now() >= expiresAt) return;
            try {
              if (db.inWriteTransaction) binding.requireInTransaction(db);
              else binding.requireCurrent();
              return observation.snapshot;
            } catch {
              return;
            }
          },
          claim(...args) {
            if (db.raw.isTransaction || admitted) return false;
            admitted = true;
            return source.claim(...args);
          },
          async attempt(plan, stop, valid) {
            if (!("register" in source))
              return source.attempt(plan, stop, valid);
            if (
              !admitted ||
              view.status !== "confirmation_required" ||
              view.digest !== fontPreparationDigest(plan)
            )
              throw unavailableRegistration();
            const common = {
              operationId,
              connectionId,
              issuedAt,
              requestId: randomUUID(),
              apiId: source.apiId,
              apiEpoch: source.apiEpoch,
              referenceHash: referenceHash(view.reference),
              planDigest: view.digest,
              deadline: expiresAt,
              receiptExpiresAt: source.receiptExpiresAt,
              userId: actor.userId,
              securityVersion,
            };
            const receipt =
              kind === "web"
                ? { ...common, kind: "web" as const }
                : {
                    ...common,
                    kind: "render" as const,
                    serviceAccountId: actor.id,
                    serviceAccountSecurityVersion: owner.accountVersion,
                    apiKeyId: credentialId,
                  };
            await source.register(
              {
                personal: true,
                preparationId,
                current: () => receipt,
                requireInTransaction(store) {
                  if (store !== db || !db.inWriteTransaction || publishing)
                    throw unavailableRegistration();
                  publishing = true;
                  // Recompute against ready additions, after dispatch removal.
                  // valid also checks the original plan and cancellation signal.
                  if (!valid() || stop.aborted || Date.now() >= expiresAt)
                    throw unavailableRegistration();
                  return true;
                },
              },
              plan,
              stop,
              valid,
            );
          },
        },
      });
      return view;
    } catch {
      return unavailable;
    }
  }

  async function handle(
    body: unknown,
    authenticate: () => Identity,
    routeSignal: AbortSignal,
  ) {
    // Replayed bodies can outlive the intermediate Request that forwards
    // aborts. Bind each operation to its own incoming HTTP request as well.
    const signal = requestSignal(routeSignal, { includeClient: true });
    const parsed = personalFontRequest.safeParse(body);
    if (!parsed.success) {
      if (
        body &&
        typeof body === "object" &&
        "action" in body &&
        body.action === "confirm" &&
        "reference" in body &&
        typeof body.reference === "string"
      )
        return views.confirm(
          { reference: body.reference },
          { authenticate, signal },
        );
      throw new AppError("INVALID_REQUEST", "Request body is invalid", 400);
    }
    const request = parsed.data;
    switch (request.action) {
      case "preview":
        return preview(request.input, authenticate, signal);
      case "result":
        return readPersonalPreparationCommit(
          db,
          referenceHash(request.reference),
          request.digest,
          (receipt) => {
            const identity = authenticate();
            const { actor, credentialId } = identity;
            if (
              signal.aborted ||
              actor.userId !== receipt.userId ||
              identity.securityVersion !== receipt.securityVersion ||
              receipt.connectionId !==
                personalConnection(
                  receipt.operationId,
                  receipt.kind,
                  credentialId,
                )
            )
              return false;
            if (receipt.kind === "web")
              return (
                identity.kind === "web" &&
                actor.type === "user" &&
                actor.id === receipt.userId
              );
            return (
              identity.kind === "render" &&
              actor.type === "service_account" &&
              actor.id === receipt.serviceAccountId &&
              credentialId === receipt.apiKeyId &&
              identity.accountVersion === receipt.serviceAccountSecurityVersion
            );
          },
        );
      case "cancel":
        views.cancel(request.reference, authenticate);
        return { status: "cancellation_requested" } as const;
      case "confirm": {
        const { reference, view } = request;
        // A substituted or malformed display burns only the addressed reference.
        return views.confirm(
          view &&
            typeof view === "object" &&
            "reference" in view &&
            view.reference === reference
            ? view
            : { reference },
          { authenticate, signal },
        );
      }
    }
  }
  return { handle, dispose: views.dispose };
}
