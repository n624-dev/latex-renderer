import { loadRuntime, reader } from "./font-load-reader.js";
import {
  RendererSourceStore,
  type OfflinePersonalFontSupply,
} from "../../packages/renderer-core/src/index.js";
import { fontDocument } from "../../packages/renderer-core/src/font-check.js";
import {
  preparationInputDigest,
  preparationSelection,
} from "../../packages/renderer-core/src/font-preparation-observations.js";
import { onTestFinished, vi } from "vitest";
import {
  fontPreparationScopes,
  localFontPreparationScopes,
} from "../../packages/contracts/src/index.js";
import { fontInspectionSchema } from "../../packages/contracts/src/font-supply.js";
import { RendererDatabase, requestSignal } from "@latex-renderer/database";
import {
  type LocalRegistration,
  type PersonalRegistration,
  type RemoteRegistration,
  fontSupplyGeneration,
  inspectionFrame,
  preparationCandidate,
  readLocalPreparationCommit,
  startPreparationApi,
  unavailable,
} from "@latex-renderer/database/font-handoff";
import { sha256Hex, DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import type { mountOfflineLocalFonts } from "../../apps/internal-api/src/local-font-transport.js";
import {
  fontLeaseId,
  withFontLease,
} from "../../apps/renderer-worker/src/font-recovery.js";
import { fontPreparationLoadUnderLease } from "../../apps/renderer-worker/src/font-preparation-load.js";
import type { PreparationLoadCheck } from "../../packages/renderer-core/src/font-preparation-load.js";
import { durablePreparationBoundary } from "../../packages/renderer-core/src/durable-font-preparation.js";
import {
  fontPreparationDigest,
  planFor,
} from "../../packages/renderer-core/src/font-preparation.js";
import {
  offlineReleaseReview,
  type ReleasePreparation,
  type RemoteReview,
  type WebReview,
} from "../../packages/renderer-core/src/font-preparation-supply.js";
import * as reviewSource from "../../packages/renderer-core/src/font-review-bundle.js";
import {
  bundle,
  ledger,
  ledgerEntry,
  ledgerReview,
  ledgerTime,
} from "../fixtures/font-review-ledger.js";
import { defined } from "./assert-defined.js";
import { reviewedSnapshot } from "./font-preparation-view.js";
import { insertArchivedReview } from "./font-review.js";

import type {
  RemoteSupply,
  previewRemoteRegistration,
} from "../../apps/remote-mcp/src/font-registration.js";
type Mount = Parameters<typeof mountOfflineLocalFonts>;

// Only the release files, prior inspection and isolated reader are fixtures.
// Keep separate review connections even while a service holds its write lock.
export function localRegistration(
  { database, storageRoot, maxUserStorageBytes }: Mount[1],
  resultReader: RendererDatabase,
  workerMismatch: boolean,
): Mount[2] {
  const fixture = registrationFixture(
    database,
    storageRoot,
    maxUserStorageBytes,
    workerMismatch,
    "local-api",
  );
  return {
    capacity: 4,
    reader: resultReader,
    readReceipt: readLocalPreparationCommit,
    open(input, preparationId, actor, issuer) {
      return fixture.open(input, preparationId, actor, {
        ...issuer,
        deadline: ledgerTime + 60000,
      });
    },
  };
}

type Options = Parameters<typeof previewRemoteRegistration>[0];
export function remoteSupply(
  {
    database,
    storageRoot,
    input,
    maxUserStorageBytes,
  }: Pick<
    Options,
    "database" | "storageRoot" | "input" | "maxUserStorageBytes"
  >,
  workerMismatch = false,
  afterInspection?: () => void,
) {
  const fixture = registrationFixture(
    database,
    storageRoot,
    maxUserStorageBytes,
    workerMismatch,
    "remote-api",
    afterInspection,
  );
  const open: Options["open"] = (issuer) =>
    fixture.open(
      input,
      issuer.preparationId,
      { type: "user", id: issuer.userId, userId: issuer.userId },
      issuer,
    );
  return { open, epoch: fixture.epoch };
}

type PersonalIssuer = Parameters<OfflinePersonalFontSupply["open"]>[3];
export function personalRegistration(
  {
    database,
    storageRoot,
    maxUserStorageBytes,
  }: Pick<Mount[1], "database" | "storageRoot" | "maxUserStorageBytes">,
  workerMismatch = false,
): OfflinePersonalFontSupply {
  const fixture = registrationFixture(
    database,
    storageRoot,
    maxUserStorageBytes,
    workerMismatch,
    "personal-api",
  );
  return {
    capacity: 4,
    open(input, preparationId, actor, issuer) {
      const source = fixture.open(input, preparationId, actor, {
        ...issuer,
        deadline: ledgerTime + 60000,
      });
      function observe(publishing: boolean) {
        const observation = source.current(publishing);
        if (observation) return { ...observation, ownerUserId: actor.userId };
      }
      return {
        ...source,
        current: () =>
          database.raw.isTransaction ? undefined : observe(false),
        currentLocked: (publishing) =>
          database.inWriteTransaction ? observe(publishing) : undefined,
      };
    },
  };
}

type LocalArgs = Parameters<Mount[2]["open"]>;
type Issuer =
  | ((LocalArgs[3] | PersonalIssuer) & { deadline: number })
  | Parameters<Options["open"]>[0];
type Supply = RemoteSupply<
  LocalRegistration | RemoteRegistration | PersonalRegistration
>;

function registrationFixture(
  database: RendererDatabase,
  storageRoot: string,
  maxUserStorageBytes: number,
  workerMismatch: boolean,
  apiId: string,
  afterInspection?: () => void,
) {
  const path = defined(database.raw.location());
  const worker = new RendererDatabase(path);
  const apiReviews = new RendererDatabase(path, { readonly: true });
  const workerReviews = new RendererDatabase(path, { readonly: true });
  onTestFinished(() => {
    worker.close();
    apiReviews.close();
    workerReviews.close();
  });
  const read = vi
    .spyOn(reviewSource, "readReviewBundle")
    .mockReturnValue(bundle());
  const review = ledgerReview();
  insertArchivedReview(database.raw, review);
  const entry = ledgerEntry();
  const inspection = fontInspectionSchema.parse(entry.inspection);
  const frame = Buffer.from(
    inspectionFrame("ttf", inspection.output, entry.inspection.faces),
  );
  const blobs = new Map(
    ["Demo original", ...entry.evidence].map((text) => [
      sha256Hex(text),
      Buffer.from(text),
    ]),
  );
  const api = startPreparationApi(database, storageRoot, apiId);
  return {
    epoch: api.epoch,
    open(
      input: LocalArgs[0],
      preparationId: string,
      actor: LocalArgs[2],
      issuer: Issuer,
    ): Supply {
      const { operationId, connectionId, deadline } = issuer;
      const securityVersion =
        "remoteDigest" in issuer
          ? issuer.securityVersion
          : issuer.userSecurityVersion;
      const { id: serviceAccountId, userId } = actor;
      const personal = "kind" in issuer && !("remoteDigest" in issuer);
      const web = personal && issuer.kind === "web";
      const operation = { apiId, operationId, connectionId, preparationId };
      function service(db: RendererDatabase, reviews: RendererDatabase) {
        const state = reviewedSnapshot(actor).state;
        defined(state.report.items[0]).path = "main.tex";
        const sources = new RendererSourceStore(
          db,
          storageRoot,
          DEFAULT_RESOURCE_LIMITS,
          maxUserStorageBytes,
        );
        const common = {
          db,
          reviews,
          storageRoot,
          maxUserStorageBytes,
          preparationId,
          authorize: () => "acquire",
          current: () => {
            const observation = {
              actor: state.actor,
              scopes: new Set<(typeof localFontPreparationScopes)[number]>(
                personal || "remoteDigest" in issuer
                  ? fontPreparationScopes
                  : localFontPreparationScopes,
              ),
              administrator: false,
              phase: "preparation",
              origin: "document",
              scope: "private",
              thirdParty: false,
              policy: "confirm",
              outputs: ["pdf"],
              inputDigest: sha256Hex(JSON.stringify(input)),
              enabledSources: ["github-releases"],
              selected: [],
              report: state.report,
              runtimeDigest: state.runtimeDigest,
              local: { runtimeDigest: state.runtimeDigest },
            } satisfies ReturnType<ReleasePreparation["current"]>;
            if (!personal) return observation;
            const document = fontDocument(db, sources, actor, input);
            const selection = defined(
              preparationSelection(db, actor, input, document.engine),
            );
            if (
              document.source.owner_user_id !== userId ||
              document.engine !== observation.report.engine
            )
              throw unavailable();
            return {
              ...observation,
              ...selection,
              inputDigest: preparationInputDigest(input, document, {
                ...observation,
                ...selection,
              }),
            };
          },
        } satisfies Omit<ReleasePreparation, "grant">;
        const grant = {
          userId,
          securityVersion,
          deadline,
          generation: fontSupplyGeneration(db),
        };
        const owner = (
          web
            ? {
                ...common,
                grant: {
                  ...grant,
                  credential: { type: "user", webDigest: connectionId },
                },
              }
            : "remoteDigest" in issuer
              ? {
                  ...common,
                  grant: {
                    ...grant,
                    credential: {
                      type: "user",
                      remoteDigest: issuer.remoteDigest,
                    },
                  },
                }
              : {
                  ...common,
                  grant: {
                    ...grant,
                    credential: {
                      type: "service_account",
                      id: serviceAccountId,
                      apiKeyId: issuer.credentialId,
                    },
                  },
                }
        ) satisfies ReleasePreparation | RemoteReview | WebReview;
        const source = offlineReleaseReview(owner);
        function resolve() {
          const snapshot = defined(source.snapshot());
          const plan = defined(planFor(preparationId, snapshot));
          const planDigest = fontPreparationDigest(plan);
          const { actor, selected, runtimeDigest } = plan;
          return {
            grant: {
              ...operation,
              ...owner.grant,
              planDigest,
              runtimeDigest,
              reviewExpiresAt: deadline,
            },
            approval: {
              actor,
              selected,
              planDigest,
              preparationId,
              expiresAt: deadline,
            },
            plan,
          };
        }
        return { source, resolve };
      }
      const local = service(database, apiReviews);
      let load: PreparationLoadCheck["check"] | undefined;
      const durable = durablePreparationBoundary({
        db: database,
        storageRoot,
        maxUserStorageBytes,
        current: local.source.current,
        inspect: () =>
          Promise.resolve({
            files: [{ inspection, frame, member: review.record.member }],
            blobs,
          }),
        loadCheck: {
          current: () => local.resolve().approval,
          check: (...args) => defined(load)(...args),
        },
      });

      return {
        claim: (...args) => durable.claim(...args),
        apiId,
        apiEpoch: api.epoch,
        receiptExpiresAt: ledgerTime + 120000,
        current(publishing) {
          const snapshot = publishing
            ? local.source.snapshot()
            : durable.current();
          if (snapshot)
            return { preparationId, snapshot: { ...snapshot, deadline } };
        },
        async register(registration, plan, signal, valid) {
          const { config } = loadRuntime(
            storageRoot,
            reviewedSnapshot(actor).state.runtimeDigest,
          );
          config.databasePath = path;
          await withFontLease(config, async (journal) => {
            load = async (batch, stop, recheck) => {
              let receiver: ReturnType<typeof fontPreparationLoadUnderLease>;
              let currentGrant: Parameters<typeof receiver.inspectDispatch>[1];
              await api.registerOffline(
                registration,
                batch,
                stop,
                recheck,
                () => {
                  const grant = local.resolve().grant;
                  const { credential } = grant;
                  if (!("webDigest" in credential))
                    return { ...grant, credential };
                  if (!web || "remoteDigest" in issuer) throw unavailable();
                  return {
                    ...grant,
                    credential: {
                      type: "user",
                      sessionHash: issuer.credentialId,
                    },
                  };
                },
                (abort) => {
                  if (workerMismatch)
                    read.mockReturnValue(
                      bundle({ ...ledger(), issuedAt: ledgerTime }),
                    );
                  const independent = service(worker, workerReviews);
                  const lease = {
                    workerId: config.workerId,
                    leaseId: defined(fontLeaseId(config, journal)),
                  };
                  function readClaim() {
                    const { approval, plan } = independent.resolve();
                    if (
                      plan.engine !== "lualatex" ||
                      (!personal && plan.selected.length)
                    )
                      throw unavailable();
                    return {
                      ...approval,
                      ...lease,
                      engine: "lualatex" as const,
                      runtimeDigest: plan.runtimeDigest,
                      outputs: [
                        ...plan.selected.map(({ id, output }) => {
                          const { filename, faces, scope } =
                            worker.fonts.inspect(userId, id);
                          if (scope !== "private") throw unavailable();
                          return {
                            filename,
                            output,
                            faces:
                              fontInspectionSchema.shape.faces.parse(faces),
                          };
                        }),
                        ...plan.files.map((file) => defined(file.inspection)),
                      ],
                    };
                  }
                  // Initial approval and reader checks can run outside a
                  // transition. Read the revision, plan and selected faces
                  // together, reusing the Worker lock when already held.
                  const claim = () => worker.readSnapshot(readClaim);
                  const approved = claim();
                  receiver = fontPreparationLoadUnderLease(
                    worker,
                    config,
                    journal,
                    approved,
                    claim,
                    signal,
                  );
                  currentGrant = () => {
                    const grant = independent.resolve().grant;
                    return {
                      ...grant,
                      ...lease,
                      credential:
                        grant.credential.type === "user"
                          ? { type: "user" }
                          : grant.credential,
                    };
                  };
                  abort.throwIfAborted();
                  receiver.present(defined(preparationCandidate(worker)));
                  reader({ approved, inspections: approved.outputs });
                  return Promise.resolve();
                },
                async (abort) => {
                  await receiver.inspectDispatch(abort, currentGrant);
                  afterInspection?.();
                },
              );
            };
            await durable.attempt(plan, requestSignal(signal), valid);
          });
        },
      };
    },
  };
}
