import { randomBytes, createHash } from "node:crypto";

export const installationSnapshotDigest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const activationPhase = "restoring-activation";
const phases = new Set([
  "pending",
  "owner-ready",
  "committed",
  activationPhase,
]);
export function installationUnitActive(loadState, activeState) {
  if (
    loadState !== "loaded" ||
    ![
      "active",
      "inactive",
      "failed",
      "activating",
      "deactivating",
      "reloading",
    ].includes(activeState)
  )
    throw new Error("Cannot determine installation service state");
  return !["inactive", "failed"].includes(activeState);
}
const allowedUnits = new Set(
  [
    "api",
    "admin-api",
    "remote-mcp",
    "internal-api",
    "worker",
    "web",
    "standalone-gateway",
    "ingress",
    "image-manager",
    "update-manager",
  ].map((name) => `latex-renderer-${name}.service`),
);
allowedUnits.add("latex-renderer-status.socket");
allowedUnits.add("latex-renderer-backup-control.socket");
for (const name of [
  "backup",
  "audit-export",
  "cleanup",
  "image-log-cleanup",
  "image-operation-watchdog",
  "image-refresh",
  "update-refresh",
  "update-recovery-gc",
  "worker-reconcile",
  "engine-idle",
])
  allowedUnits.add(`latex-renderer-${name}.timer`);
export function validateInstallationJournal(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !==
      (value.recoverForward === true
        ? "after,before,format,id,kind,phase,recoverForward,units"
        : Object.hasOwn(value, "rollback")
          ? "after,before,format,id,kind,phase,rollback,units"
          : "after,before,format,id,kind,phase,units") ||
    ((value.recoverForward === true || Object.hasOwn(value, "rollback")) &&
      value.kind !== "ingress") ||
    value.format !== 1 ||
    !phases.has(value.phase) ||
    !["initial", "ingress"].includes(value.kind) ||
    (value.phase === activationPhase && value.kind !== "ingress") ||
    !/^[a-f0-9]{48}$/.test(value.id) ||
    !Array.isArray(value.units) ||
    value.units.length > 24 ||
    value.units.some(
      (unit) => typeof unit !== "string" || !allowedUnits.has(unit),
    ) ||
    new Set(value.units).size !== value.units.length
  )
    throw new Error("Invalid installation recovery journal");
  const slots = Object.keys(value.before ?? {})
    .sort()
    .join(",");
  for (const entries of [
    value.before,
    value.after,
    ...(Object.hasOwn(value, "rollback") ? [value.rollback] : []),
  ]) {
    if (
      !entries ||
      typeof entries !== "object" ||
      Array.isArray(entries) ||
      Object.keys(entries).length > 12 ||
      Object.keys(entries).sort().join() !== slots
    )
      throw new Error("Invalid installation files");
    for (const [slot, contents] of Object.entries(entries))
      if (
        !/^[a-zA-Z]+$/.test(slot) ||
        !(
          contents === null ||
          (typeof contents === "string" &&
            Buffer.byteLength(contents) <= 600 * 1024)
        )
      )
        throw new Error("Invalid installation file snapshot");
  }
  return value;
}
/** Called ONLY under the shared host mutation lock. Files use adapter-fixed
 * slots. Owner/key creation is deliberately irreversible: no database backup
 * or credential is ever restored/deleted to undo a failed service start.
 */
export async function inspectInstallation(
  store,
  host,
  candidate,
  { readOnly = false } = {},
) {
  const pending = await store.journal();
  if (
    pending &&
    (pending.phase !== "pending" ||
      (await host.ownerState(pending.id)) !== "none")
  )
    throw Object.assign(new Error("Recover installation first"), {
      code: "RECOVERY_REQUIRED",
    });
  await host.validateReview?.(candidate);
  if (!readOnly) await host.preflight(candidate);
  const before = pending
    ? await store.snapshotFiles(pending.before)
    : await store.snapshot(candidate);
  return {
    envelope: { candidate, baseSha256: installationSnapshotDigest(before) },
    before,
    pending,
  };
}
export async function reviewInstallation(store, host, candidate, options) {
  return (await inspectInstallation(store, host, candidate, options)).envelope;
}
async function stop(host, units) {
  for (const unit of [
    ...units.filter((value) => value === "latex-renderer-ingress.service"),
    ...units.filter((value) => value.endsWith(".timer")),
    ...units.filter(
      (value) =>
        value !== "latex-renderer-ingress.service" &&
        !value.endsWith(".timer") &&
        !value.endsWith("-manager.service"),
    ),
    ...units.filter((value) => value.endsWith("-manager.service")),
  ])
    await host.stop(unit);
  for (const unit of units)
    if (await host.active(unit)) throw new Error("Consumer did not stop");
}
async function publishInitialInstallation(
  store,
  host,
  journal,
  recover = false,
) {
  if (journal.kind === "initial" && host.confirmInitialRuntime) {
    const { environment } = await store.snapshotFiles({ environment: null });
    if (environment !== journal.after.environment) {
      const publish = (files) =>
        store.replace(files, (name) => {
          if (name === "environment") return host.confirmInitialRuntime(files);
        });
      try {
        await publish(journal.after);
      } catch (error) {
        if (
          !recover ||
          environment !== journal.before.environment ||
          error.code !== "AFFECTED_INITIAL_RUNTIME" ||
          !host.replaceAffectedInitialRuntime
        )
          throw error;
        const after = await host.replaceAffectedInitialRuntime(journal.after);
        journal = validateInstallationJournal({
          ...journal,
          phase: "owner-ready",
          after,
        });
        await store.saveJournal(journal);
        await publish(after);
      }
      return journal;
    }
  }
  await store.replace(journal.after);
  return journal;
}

async function finish(store, host, journal, recover = false) {
  await stop(host, journal.units);
  // Also covers a crash between SQLite commit and the owner's phase update.
  await store.saveJournal({ ...journal, phase: "owner-ready" });
  journal = await publishInitialInstallation(store, host, journal, recover);
  await host.validatePublished(journal.after);
  await host.prepareServices?.(journal.after, journal.units);
  await host.activateEngine?.(journal.after, journal.units);
  for (const unit of journal.units) await host.start(unit);
  for (const unit of journal.units)
    if (!(await host.active(unit))) throw new Error("Consumer did not start");
  await host.finishServices?.(journal.after, journal.units);
  await host.health(journal.after);
  for (const unit of journal.units)
    if (!(await host.active(unit)))
      throw new Error("Consumer stopped during health checks");
  if (
    installationSnapshotDigest(await store.snapshotFiles(journal.after)) !==
    installationSnapshotDigest(journal.after)
  )
    throw new Error("Installation changed during health checks");
  await store.saveJournal({ ...journal, phase: "committed" });
  await host.finalize?.(journal.units);
  host.refreshTimers?.resume();
  await store.clear();
}
/** Read-only boot handoff while a foreground installer owns the lock. Exact
 * owner proof, published files and stopped consumers are mandatory. No repair
 * or journal cleanup is permitted here; foreground health must still commit.
 */
export async function installationReadyForConsumerStart(store, host) {
  const journal = await store.journal();
  if (!journal || journal.kind !== "initial" || journal.phase !== "owner-ready")
    return false;
  await store.assertCompatible(journal);
  if ((await host.ownerState(journal.id)) !== "ours") return false;
  if (
    installationSnapshotDigest(await store.snapshotFiles(journal.after)) !==
    installationSnapshotDigest(journal.after)
  )
    return false;
  for (const unit of journal.units) if (await host.active(unit)) return false;
  return true;
}
export async function recoverInstallation(
  store,
  host,
  beforeStart = false,
  activationOnly = false,
) {
  const journal = await store.journal();
  if (!journal || (activationOnly && journal.phase !== activationPhase))
    return { recovered: false };
  validateInstallationJournal(journal);
  await store.assertCompatible(journal);
  const owner = await host.ownerState(journal.id);
  if (owner === "foreign")
    throw new Error("Installation owner changed outside transaction");
  using refresh = host.refreshTimers;
  refresh?.pause(journal.units);
  if (journal.phase === "committed") {
    if (
      owner !== "ours" ||
      installationSnapshotDigest(await store.snapshotFiles(journal.after)) !==
        installationSnapshotDigest(journal.after)
    )
      throw new Error("Committed installation state does not match");
    if (beforeStart) {
      // Boot recovery is a dependency of consumers; never start recursively.
      await host.finalize?.(journal.units);
      refresh?.resume();
      await store.clear();
    } else {
      // Durable commit may precede persistent enable. Foreground recovery must
      // prove that consumers actually run before claiming a verified result.
      await finish(store, host, journal);
    }
    return { recovered: true, committed: true };
  }
  if (journal.kind === "ingress") {
    if (owner !== "ours")
      throw new Error("Existing owner was changed or removed");
    const restoring = journal.phase === activationPhase;
    // A broken baseline can use a validated snapshot for the old endpoint
    // or, for a repair of the same endpoint, the validated candidate.
    const files = journal.recoverForward
      ? journal.after
      : (journal.rollback ?? journal.before);
    if (beforeStart) {
      for (const unit of journal.units)
        if (await host.active(unit))
          throw new Error("Boot recovery requires stopped services");
    } else if (!restoring) await stop(host, journal.units);
    if (!restoring) await store.replace(files);
    if (
      installationSnapshotDigest(await store.snapshotFiles(files)) !==
      installationSnapshotDigest(files)
    )
      throw new Error("Restored installation changed during recovery");
    if (!restoring || beforeStart) {
      await host.validatePublished(files, beforeStart);
      await host.prepareServices?.(files, journal.units, beforeStart);
    }
    if (beforeStart) {
      if (!restoring)
        await store.saveJournal({ ...journal, phase: activationPhase });
      await host.queueRecoveryActivation();
      return { recovered: true, pendingHealth: true };
    }
    // Boot validates files without starting LAN renewal behind the guard.
    // Complete that step for either recovery direction before public health.
    if (restoring) await host.validatePublished(files);
    await host.activateEngine?.(files, journal.units);
    for (const unit of journal.units) await host.start(unit);
    await host.finishServices?.(files, journal.units);
    await host.health(files);
    for (const unit of journal.units)
      if (!(await (host.operational ?? host.active)(unit)))
        throw new Error("Restored consumer is not operational");
    await host.verifyActivation?.(files, journal.units);
    if (
      installationSnapshotDigest(await store.snapshotFiles(files)) !==
      installationSnapshotDigest(files)
    )
      throw new Error("Restored installation changed during recovery");
    if (journal.recoverForward) {
      await store.saveJournal({ ...journal, phase: "committed" });
      await host.finalize?.(journal.units);
    }
    refresh?.resume();
    await store.clear();
    return journal.recoverForward
      ? { recovered: true, committed: true }
      : { recovered: true, rolledBack: true };
  }
  // Once the initial owner is committed, recover FORWARD using the private
  // journal. Password plaintext is not needed or stored in that journal.
  if (owner === "ours") {
    if (beforeStart) {
      for (const unit of journal.units)
        if (await host.active(unit))
          throw new Error("Boot recovery requires stopped services");
      const updated = await publishInitialInstallation(
        store,
        host,
        journal,
        true,
      );
      await host.validatePublished(updated.after, true);
      await host.prepareServices?.(updated.after, updated.units, true);
      // Keep the journal until an explicit foreground recovery proves health.
      return { recovered: true, pendingHealth: true };
    }
    await finish(store, host, journal, true);
    return { recovered: true, committed: true };
  }
  if (journal.phase !== "pending")
    throw new Error("Committed owner is missing");
  if (beforeStart) {
    for (const unit of journal.units)
      if (await host.active(unit))
        throw new Error("Boot recovery requires stopped services");
  } else await stop(host, journal.units);
  await store.replace(journal.before);
  // Even migration without an owner may already have created a database.
  // Keep the provenance journal so the operator can resubmit credentials,
  // rather than deleting that DB or mistaking it for an unrelated fresh host.
  return { recovered: true, rolledBack: true, awaitingCredentials: true };
}
export async function applyInstallation(
  store,
  host,
  envelope,
  credentials,
  verifyQuiesced,
) {
  if (
    !envelope ||
    Object.keys(envelope).sort().join() !== "baseSha256,candidate" ||
    !/^[a-f0-9]{64}$/.test(envelope.baseSha256)
  )
    throw new Error("Invalid installation approval");
  const {
    envelope: reviewed,
    before,
    pending,
  } = await inspectInstallation(store, host, envelope.candidate, {
    readOnly: true,
  });
  if (reviewed.baseSha256 !== envelope.baseSha256)
    throw Object.assign(new Error("Installation review is stale"), {
      code: "STALE_APPROVAL",
    });
  // Validate secrets/owner policy before creating keys or a journal.
  credentials =
    (await host.validateCredentials(envelope.candidate, credentials, before)) ??
    credentials;
  const after = await host.files(
    envelope.candidate,
    credentials,
    before,
    pending,
  );
  if (
    !pending &&
    host.kind === "ingress" &&
    (await host.unchanged?.(before, after))
  ) {
    await verifyQuiesced?.(before);
    return { installed: false, unchanged: true };
  }
  const recovery = await host.preflight(envelope.candidate, before, after);
  if (
    installationSnapshotDigest(
      pending
        ? await store.snapshotFiles(before)
        : await store.snapshot(envelope.candidate),
    ) !== envelope.baseSha256
  )
    throw Object.assign(new Error("Installation review is stale"), {
      code: "STALE_APPROVAL",
    });
  // A staged signed fix replaces the reviewed Runtime in the applied state.
  const appliedAfter = recovery?.initialRuntimeReplacement ?? after;
  // A pending journal may predate the replacement or already record it.
  if (
    pending &&
    (![after, appliedAfter].some(
      (snapshot) =>
        installationSnapshotDigest(pending.after) ===
        installationSnapshotDigest(snapshot),
    ) ||
      installationSnapshotDigest(pending.before) !==
        installationSnapshotDigest(before))
  )
    throw new Error(
      "Pending installation differs; recover the reviewed configuration first",
    );
  const journal = validateInstallationJournal({
    ...(pending ?? {
      format: 1,
      kind: host.kind ?? "initial",
      id: randomBytes(24).toString("hex"),
      phase: "pending",
      ...(recovery?.recoverForward === true ? { recoverForward: true } : {}),
      ...(recovery?.rollback ? { rollback: recovery.rollback } : {}),
      before,
      units: host.units(envelope.candidate, before, after),
    }),
    after: appliedAfter,
  });
  const previouslyActive = [];
  if (verifyQuiesced)
    for (const unit of journal.units)
      if (await host.active(unit)) previouslyActive.push(unit);
  // A crash before the override check must never recover forward to an
  // unapproved candidate, even when repairing the same ingress endpoint.
  const { recoverForward, ...rollbackJournal } = journal;
  await store.saveJournal(verifyQuiesced ? rollbackJournal : journal);
  using refresh = host.refreshTimers;
  try {
    refresh?.pause(journal.units);
  } catch (error) {
    // Nothing else has changed yet. Keep the record of an earlier attempt;
    // without a journal no recovery is needed.
    refresh?.resume();
    if (pending) await store.saveJournal(pending);
    else await store.clear();
    throw error;
  }
  let restoredReviewFailure = false;
  try {
    await stop(host, journal.units);
    if (verifyQuiesced) {
      try {
        await verifyQuiesced(before);
      } catch (error) {
        // No configuration has been published. Restore service activation
        // without replacing files, including on a broken ingress baseline.
        for (const unit of previouslyActive) await host.start(unit);
        for (const unit of previouslyActive)
          if (!(await host.active(unit)))
            throw new Error("Consumer did not restart", { cause: error });
        refresh?.resume();
        await store.clear();
        restoredReviewFailure = true;
        throw error;
      }
    }
    if (journal.kind === "initial") {
      await host.ensureSecrets(envelope.candidate, credentials);
      await host.createOwner(journal.id, envelope.candidate, credentials);
    }
    if ((await host.ownerState(journal.id)) !== "ours")
      throw new Error("Initial owner was not committed");
    await store.saveJournal({ ...journal, phase: "owner-ready" });
    await finish(store, host, journal);
  } catch (error) {
    if (restoredReviewFailure) throw error;
    if (journal.kind === "ingress" && (!recoverForward || verifyQuiesced)) {
      try {
        if (recoverForward && (await store.journal())?.recoverForward)
          throw new Error("Forward recovery required", { cause: error });
        const result = await recoverInstallation(store, host);
        if (result.committed) return { installed: true };
        if (!result.rolledBack) throw error;
      } catch (cause) {
        throw new Error("INSTALLATION_FAILED_RECOVERY_REQUIRED", { cause });
      }
      throw new Error("INGRESS_APPLY_FAILED_PREVIOUS_CONFIGURATION_RESTORED", {
        cause: error,
      });
    }
    // Resume initial provisioning or a forward-only repair via recovery.
    throw new Error("INSTALLATION_FAILED_RECOVERY_REQUIRED", { cause: error });
  }
  return { installed: true };
}
