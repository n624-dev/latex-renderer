import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { profileRecord } from "../../packages/server-setup-core/src/profile-shape.mjs";
import {
  importServerSetupReview,
  sameServerSetupReview,
} from "../../packages/server-setup-core/src/runtime-review.mjs";
import {
  decodePublicAddressReturn,
  encodePublicAddressReturn,
  hostnameCandidate,
  planPublicAddressReturn,
} from "./public-address-return.mjs";
import {
  installationJournalRoot,
  readSetupMachineId,
} from "./server-install-files.mjs";
import { ServerInstallStore } from "./server-install-store.mjs";
import { installationSnapshotDigest } from "./server-install-transaction.mjs";

const maximum = 1024;

function requireEvidence(valid) {
  if (!valid) throw new Error("Invalid public address return state");
}

async function checked(operation) {
  try {
    return await operation();
  } catch {
    // Never forward filesystem paths, private settings or parse errors.
    throw new Error("Invalid public address return state");
  }
}

// Reconstruct from independent transaction evidence even on a completed retry.
// For consumption the old ID lets us reproduce the exact reviewed bytes after
// unlink. Never issue a new return for the outgoing hostname.
function transition(
  { machineId, generation, before, after, installationSha256 },
  replacesSha256,
  consumedGeneration,
) {
  requireEvidence(
    replacesSha256 === null ||
      (typeof replacesSha256 === "string" &&
        /^[a-f0-9]{64}$/.test(replacesSha256)),
  );
  let contents = null;
  if (consumedGeneration === null) {
    contents = encodePublicAddressReturn(machineId, generation, before, after);
    requireEvidence(Buffer.byteLength(contents) <= maximum);
    if (replacesSha256 !== null)
      requireEvidence(
        replacesSha256 !==
          planPublicAddressReturn(contents, machineId, after).recordSha256,
      );
  } else {
    requireEvidence(
      typeof generation === "string" &&
        /^[a-f0-9]{48}$/.test(generation) &&
        generation !== consumedGeneration,
    );
    const prior = encodePublicAddressReturn(
      machineId,
      consumedGeneration,
      after,
      before,
    );
    requireEvidence(
      planPublicAddressReturn(prior, machineId, before).recordSha256 ===
        replacesSha256,
    );
  }
  const change = { replacesSha256, consumedGeneration, contents };
  return Object.freeze({
    ...change,
    transitionSha256: installationSnapshotDigest({
      machineId,
      generation,
      before,
      after,
      installationSha256,
      ...change,
    }),
  });
}

// The isolated slot's record intentionally survives unrelated settings edits.
// A pending installation must instead pin every byte, including any alternate
// rollback files. Only the phase may advance without changing this evidence.
export function installationReturnContext(machineId, journal) {
  const { id, before, after, rollback, units } = journal;
  requireEvidence(
    journal.kind === "ingress" &&
      !Object.hasOwn(journal, "recoverForward") &&
      typeof before.environment === "string" &&
      typeof after.environment === "string" &&
      (!Object.hasOwn(journal, "rollback") ||
        rollback?.environment === before.environment),
  );
  for (const files of [before, after, ...(rollback ? [rollback] : [])])
    requireEvidence(
      files.lanConfig == null &&
        files.lanInvitation === before.lanInvitation &&
        files.oidcSecret === before.oidcSecret &&
        files.updateEnv === before.updateEnv,
    );
  // The record codec checks the deployment and listener in both directions.
  // For a new intent also exclude simultaneous runtime or operator changes.
  try {
    const previous = importServerSetupReview(before.environment);
    const current = importServerSetupReview(after.environment);
    requireEvidence(
      sameServerSetupReview(
        { ...previous, deployment: current.deployment },
        current,
        { snapshots: true },
      ),
    );
  } catch {
    throw new Error("Invalid public address return state");
  }
  return Object.freeze({
    machineId,
    generation: id,
    before: before.environment,
    after: after.environment,
    installationSha256: installationSnapshotDigest({
      machineId,
      id,
      before,
      after,
      rollback,
      units,
    }),
  });
}

function verifiedTransition(context, change) {
  profileRecord(change, "Public address return intent", [
    "replacesSha256",
    "consumedGeneration",
    "contents",
    "transitionSha256",
  ]);
  const expected = transition(
    context,
    change.replacesSha256,
    change.consumedGeneration,
  );
  requireEvidence(isDeepStrictEqual(change, expected));
  return expected;
}

// No return-slot reads here. At restart it could contain either generation,
// or have already been unlinked. The journal cannot attest to its own host.
export async function verifyInstallationReturn(journal) {
  return checked(async () => {
    const context = installationReturnContext(
      await readSetupMachineId(),
      journal,
    );
    verifiedTransition(context, journal.publicAddressReturn);
  });
}

function requireInstallationStore(setup, journal) {
  requireEvidence(setup instanceof ServerInstallStore);
  // A custom HTTPS transition covers the complete standalone slot map.
  requireEvidence(
    Object.keys(setup.slots).length === Object.keys(journal.before).length,
  );
  for (const name of Object.keys(journal.before))
    requireEvidence(setup.slot(name));
}

// Keep this binding in memory only. A committed foreground restart takes a
// fresh binding before it stops consumers. Rollback and boot need no observer.
async function destinationBinding(setup, host, context, committed = false) {
  const observer = host.returnDestination;
  const { serving, request, attest, open } = observer;
  const checkCommit = host.checkReturnConfirmation;
  const confirm = committed ? undefined : host.confirmReturnDestination;
  requireEvidence(
    (committed || (typeof confirm === "function" && confirm !== attest)) &&
      typeof attest === "function" &&
      (open === undefined
        ? typeof serving === "function" && typeof request === "function"
        : typeof open === "function" &&
          serving === undefined &&
          request === undefined),
  );
  const readOwner = host.returnOwnerEvidence;
  const owner = (ownerIdSha256) =>
    readOwner.call(host, setup, context.before, context.after, ownerIdSha256);
  const ownerSha256 = await owner();
  requireEvidence(
    typeof ownerSha256 === "string" && /^[a-f0-9]{64}$/.test(ownerSha256),
  );
  async function recheck(ownerIdSha256) {
    requireEvidence((await owner(ownerIdSha256)) === ownerSha256);
    await host.assertReturnLock(setup);
    requireEvidence(
      host.returnDestination === observer &&
        host.returnOwnerEvidence === readOwner &&
        host.checkReturnConfirmation === checkCommit &&
        (committed || host.confirmReturnDestination === confirm) &&
        observer.open === open &&
        observer.serving === serving &&
        observer.request === request &&
        observer.attest === attest,
    );
  }
  return {
    installationSha256: context.installationSha256,
    ownerSha256,
    checkCommit,
    confirm,
    recheck,
    observer: open ? { open, attest } : { serving, request, attest },
  };
}

// This selection is private to a single locked call. Neither a destination
// supplied for consumption nor a missing slot authorizes a reverse change.
export async function selectInstallationHostname(setup, host, input) {
  return checked(async () => {
    requireEvidence(host.kind === "ingress");
    profileRecord(input, "Hostname change", ["operation", "publicOrigin"]);
    const { operation, publicOrigin } = input;
    requireEvidence(
      Object.hasOwn(input, "operation") &&
        (operation === "publish" || operation === "consume") &&
        Object.hasOwn(input, "publicOrigin") === (operation === "publish"),
    );
    await host.assertReturnLock(setup);
    await setup.checkSetupJournals();
    const machineId = await readSetupMachineId();
    const environment = await setup.read(setup.slot("environment"));
    const records = publicAddressReturnStore(setup);
    const contents = await records.read(machineId, environment);
    const previous =
      contents === null
        ? null
        : planPublicAddressReturn(contents, machineId, environment);
    const origin =
      operation === "consume" ? previous?.patch.publicOrigin : publicOrigin;
    requireEvidence(
      typeof origin === "string" &&
        (operation === "consume") === (origin === previous?.patch.publicOrigin),
    );
    const candidate = hostnameCandidate(environment, origin);
    await host.assertReturnLock(setup);
    return {
      operation,
      candidate,
      previousOrigin: previous?.patch.publicOrigin ?? null,
      async recheck(review, before) {
        requireEvidence(
          before.environment === environment &&
            review.operation === operation &&
            review.destinationOrigin === origin &&
            review.recordSha256 === (previous?.recordSha256 ?? null) &&
            (await readSetupMachineId()) === machineId &&
            (await records.read(machineId, environment)) === contents,
        );
        await host.assertReturnLock(setup);
      },
    };
  });
}

// Only the locked installer supplies these callbacks. Never take approval,
// reader capabilities or a proposed transition from the setup envelope.
export async function prepareInstallationReturn(
  setup,
  host,
  journal,
  envelope,
  request,
) {
  return checked(async () => {
    requireInstallationStore(setup, journal);
    profileRecord(request, "Installation return request", [
      "operation",
      "approve",
      "compatibility",
      "planSha256",
    ]);
    const { operation, approve, compatibility } = request;
    requireEvidence(
      journal.phase === "pending" &&
        (!Object.hasOwn(request, "planSha256") ||
          request.planSha256 ===
            installationSnapshotDigest({
              after: journal.after,
              units: journal.units,
            })) &&
        typeof host.returnOwnerEvidence === "function" &&
        typeof host.returnReaderEvidence === "function" &&
        (operation === "publish" || operation === "consume") &&
        typeof approve === "function" &&
        typeof compatibility === "function",
    );
    const original = JSON.stringify(journal);
    await host.assertReturnLock(setup);
    const machineId = await readSetupMachineId();
    const context = installationReturnContext(machineId, journal);
    const { generation, before, after, installationSha256 } = context;
    const destination = importServerSetupReview(after);
    const base = installationSnapshotDigest(journal.before);
    const matchesReview = () =>
      base === envelope.baseSha256 &&
      sameServerSetupReview(destination, envelope.candidate, {
        snapshots: true,
      });
    requireEvidence(matchesReview());
    const records = publicAddressReturnStore(setup);
    const previous = await records.read(machineId, before);
    const prior =
      previous === null
        ? null
        : planPublicAddressReturn(previous, machineId, before);
    const destinationOrigin = destination.deployment.ingress.publicOrigin;
    // Returning to the recorded origin must consume the slot, never publish
    // a reverse generation. Validate both directions before showing a review.
    requireEvidence(
      (operation === "consume") ===
        (prior?.patch.publicOrigin === destinationOrigin),
    );
    if (operation === "publish")
      encodePublicAddressReturn(machineId, generation, before, after);
    else {
      const consumed = decodePublicAddressReturn(previous, machineId, before);
      requireEvidence(
        encodePublicAddressReturn(
          machineId,
          consumed.generation,
          after,
          before,
        ) === previous,
      );
    }
    // ownerState requires the durable journal. Bind a separate, private
    // observation to this approval only, never to the record or journal.
    const readReaders = () => host.returnReaderEvidence(setup);
    const readersSha256 = await readReaders();
    requireEvidence(
      typeof readersSha256 === "string" && /^[a-f0-9]{64}$/.test(readersSha256),
    );
    const binding = await destinationBinding(setup, host, context);
    const evidence = {
      operation,
      generation,
      currentOrigin:
        importServerSetupReview(before).deployment.ingress.publicOrigin,
      destinationOrigin,
      recordSha256: prior?.recordSha256 ?? null,
    };
    const review = Object.freeze({
      ...evidence,
      reviewSha256: installationSnapshotDigest({
        ...evidence,
        installationSha256,
        readersSha256,
        ownerSha256: binding.ownerSha256,
        priorReviewSha256: prior?.reviewSha256 ?? null,
      }),
    });

    async function checkHost(change) {
      if (change) host.activationStage?.("compatibility");
      const support = await compatibility(review);
      profileRecord(support, "Installation return support", [
        "destinationHealth",
      ]);
      requireEvidence(support.destinationHealth === true);
      await host.assertReturnLock(setup);
      if (change) host.activationStage?.("readers");
      requireEvidence((await readReaders()) === readersSha256);
      if (change) host.activationStage?.("snapshot");
      requireEvidence(
        (await readSetupMachineId()) === machineId &&
          installationSnapshotDigest(
            await setup.snapshotFiles(journal.before),
          ) === base &&
          (await setup.journal()) === null &&
          JSON.stringify(journal) === original &&
          matchesReview(),
      );
      if (change) await records.assertState(context, change, "prior");
      if (change) host.activationStage?.("binding");
      await binding.recheck();
    }

    await checkHost();
    host.activationStage?.("approval");
    requireEvidence((await approve(review)) === review.reviewSha256);
    host.activationStage?.("record");
    const change =
      operation === "consume"
        ? await records.prepareConsumption(context, prior.reviewSha256)
        : await records.preparePublication(context, review.recordSha256);
    const beforeRename = () =>
      checked(async () => {
        await checkHost(change);
        host.activationStage?.("pending");
      });
    await beforeRename();
    return { change, beforeRename, destination: binding };
  });
}

// Open only inside the installation host's existing exclusive lock. Pin the
// exact journal bytes independently of objects passed to service adapters.
export async function installationReturnRecovery(setup, host, journal) {
  requireInstallationStore(setup, journal);
  const input = journal;
  const original = JSON.stringify(journal);
  journal = JSON.parse(original);
  const committed = JSON.stringify({ ...journal, phase: "committed" });
  const change = journal.publicAddressReturn;
  const records = publicAddressReturnStore(setup);
  const context = installationReturnContext(
    await readSetupMachineId(),
    journal,
  );
  let destination;

  async function check(bytes, files, state, ownerIdSha256) {
    await host.assertReturnLock(setup);
    requireEvidence((await host.ownerState(journal.id)) === "ours");
    if (destination) await checked(() => destination.recheck(ownerIdSha256));
    if (files)
      requireEvidence(
        installationSnapshotDigest(await setup.snapshotFiles(files)) ===
          installationSnapshotDigest(files),
      );
    else await setup.assertCompatible(journal);
    if (state) await records.assertState(context, change, state);
    // The strict reader rechecks the current machine and canonical encoding.
    requireEvidence(JSON.stringify(await setup.journal()) === bytes);
    await host.assertReturnLock(setup);
  }

  const prior = (files) => check(original, files, "prior");
  const guard = () => check(committed, journal.after);
  const result = () => check(committed, journal.after, "result");
  const rollback = () => prior(journal.rollback ?? journal.before);
  if (journal.phase === "committed")
    await check(committed, journal.after, "committed");
  else if (journal.phase === "restoring-activation") await rollback();
  else await prior();

  return {
    compatible: () => prior(),
    unpublished: () => prior(journal.before),
    bindDestination(approved) {
      return checked(async () => {
        requireEvidence(
          !destination && ["owner-ready", "committed"].includes(journal.phase),
        );
        const retry = journal.phase === "committed";
        const binding =
          approved ?? (await destinationBinding(setup, host, context, retry));
        requireEvidence(
          binding.installationSha256 === context.installationSha256,
        );
        await binding.recheck();
        destination = binding;
        // Start before the first provisional file replacement. Activation,
        // health, observation and the durable rename all spend this budget.
        const start = {
          wall: Date.now(),
          monotonic: globalThis.performance.now(),
        };
        const state = retry ? "committed" : "prior";
        async function installed(ownerIdSha256) {
          for (const unit of journal.units)
            requireEvidence((await host.active(unit)) === true);
          await check(original, journal.after, state, ownerIdSha256);
          requireEvidence(JSON.stringify(input) === original);
        }
        let attempted = false;
        return () =>
          checked(async () => {
            requireEvidence(!attempted);
            attempted = true;
            const { verifyReturnDestination } =
              await import("./public-address-return-health.mjs");
            await installed();
            const gate = await verifyReturnDestination(
              journal,
              binding,
              start,
              installed,
              host.activationStage,
            );
            if (retry) return;
            return {
              beforeRename: () => checked(gate.beforeRename),
              atRename() {
                binding.checkCommit?.();
                gate.atRename();
              },
            };
          });
      });
    },
    rollback,
    async clearRollback() {
      requireEvidence(journal.phase !== "committed");
      await rollback();
      await setup.clear(rollback);
    },
    async complete() {
      await guard();
      await records.complete(context, change, guard);
      await result();
      await setup.clear(result);
    },
  };
}

// Only a trusted installation adapter may supply the store. The fixed sibling
// of journal.json is deliberately absent from installation snapshots.
export function publicAddressReturnStore(
  setup = new ServerInstallStore(installationJournalRoot, {}),
) {
  const journal = setup.journalSlot();
  const root = setup.root;
  requireEvidence(
    root === join(dirname(root), "installation-transaction") &&
      journal.path === join(root, "journal.json") &&
      journal.mode === 0o600 &&
      (root !== installationJournalRoot ||
        (setup.uid === 0 && journal.gid === 0)),
  );
  const slot = {
    ...journal,
    path: join(root, "public-address-return.json"),
    maximum,
  };
  const staged = { ...slot, path: slot.path + ".server-setup-tmp" };

  async function current() {
    await setup.privateRoot();
    return setup.read(slot);
  }

  function priorHash(bytes, { machineId, generation, before }) {
    if (bytes === null) return null;
    const prior = decodePublicAddressReturn(bytes, machineId, before);
    requireEvidence(prior.generation !== generation);
    return planPublicAddressReturn(bytes, machineId, before).recordSha256;
  }

  return {
    read(machineId, environment) {
      return checked(async () => {
        const bytes = await current();
        if (bytes !== null)
          decodePublicAddressReturn(bytes, machineId, environment);
        return bytes;
      });
    },
    preparePublication(context, expectedSha256) {
      return checked(async () => {
        requireEvidence(priorHash(await current(), context) === expectedSha256);
        return transition(context, expectedSha256, null);
      });
    },
    prepareConsumption(context, reviewSha256) {
      return checked(async () => {
        const { machineId, before } = context;
        const bytes = await current();
        requireEvidence(typeof reviewSha256 === "string");
        const { recordSha256 } = planPublicAddressReturn(
          bytes,
          machineId,
          before,
          reviewSha256,
        );
        const { generation } = decodePublicAddressReturn(
          bytes,
          machineId,
          before,
        );
        return transition(context, recordSha256, generation);
      });
    },
    // Rollback must still see the prior record. A committed retry may also
    // see the result, but cleanup requires the result and no staged write.
    assertState(context, change, state) {
      return checked(async () => {
        const expected = verifiedTransition(context, change);
        const observed = await current();
        if (
          state === "result" ||
          (state === "committed" && observed === expected.contents)
        )
          requireEvidence(observed === expected.contents);
        else {
          requireEvidence(state === "prior" || state === "committed");
          requireEvidence(
            priorHash(observed, context) === expected.replacesSha256,
          );
          if (state === "committed") return; // complete can retry a partial stage
        }
        requireEvidence((await setup.read(staged)) === null);
      });
    },
    // Called under the shared mutation lock with a durable committed intent.
    // Always write the reconstructed value, never caller-supplied bytes.
    complete(context, change, beforeMutation) {
      return checked(async () => {
        const expected = verifiedTransition(context, change);
        const { contents, replacesSha256 } = expected;
        const observed = await current();
        if (observed === contents) {
          // A previous rename or unlink may have succeeded just before a
          // failed directory sync. Make the observed state durable again.
          await setup.sync(root);
        } else {
          requireEvidence(priorHash(observed, context) === replacesSha256);
          const guard = async () => {
            await beforeMutation?.();
            await setup.privateRoot();
            requireEvidence((await setup.read(staged)) === contents);
            requireEvidence((await current()) === observed);
          };
          await setup.write(slot, contents, guard, guard);
        }
        requireEvidence((await current()) === contents);
        requireEvidence((await setup.read(staged)) === null);
      });
    },
  };
}
