import { fstatSync, lstatSync, statfsSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { decodeIngressManagementRecord } from "../../packages/server-setup-core/src/ingress-management.mjs";
import { ingressReloadStore } from "./ingress-reload-store.mjs";
import { inheritedIngressLoan } from "./ingress-runtime-checks.mjs";
import {
  acquireMutationLockOnHandle,
  HOST_MUTATION_DIRECTORY,
  openHostMutationLockForPath,
  RESTORE_STATE,
  restoreInProgress,
} from "./mutation-lock.mjs";
import { installationStore } from "./server-install-files.mjs";
import { setupIngressUnit } from "./server-setup-units.mjs";

// Boot requires exclusive staging and a checked unit from the pinned release.
export const stoppedBootProtocol = 2;
export const onlineBootProtocol = 2;

function deny() {
  throw new Error("Cannot verify ingress operation");
}

// These paths and versions come only from the checked launcher's private
// admission. Online completion can advance only to its own rollback intent.
function pendingHealth(stamps, stopped) {
  if (stamps.length !== 5 || !Object.isFrozen(stamps)) deny();
  const [binding] = stamps[4];
  if (!/^[a-f0-9]{64}$/.test(binding)) deny();
  const selection = stamps.slice(0, 3);
  const [journal, original] = stamps[3];
  let expected = original;
  function version(path) {
    const info = lstatSync(path, { bigint: true });
    return [info.dev, info.ino, info.size, info.ctimeNs].join(":");
  }
  function verify() {
    for (const [path, stamp] of selection) if (version(path) !== stamp) deny();
    if (expected !== null && version(journal) !== expected) deny();
  }
  return {
    verify,
    stopped,
    binding,
    beforeWrite(cleared) {
      verify();
      if (expected === null || (!stopped && !cleared && expected !== original))
        deny();
    },
    published(cleared) {
      expected = cleared ? null : version(journal);
    },
    cleared: () => expected === null,
  };
}

// Keep the writable installation store in the checked host snapshot. Only
// the reload store can select a destination, mode, owner and staging path.
function operationStore(
  setup,
  reload,
  verify,
  { online, recheck, stoppedUnit, health },
) {
  const application = online?.application;
  const record = setup.slot("ingressManagement");
  const slots = [
    record,
    ...[
      "nginx",
      "environment",
      "lanConfig",
      ...(online?.automatic ? [] : ["certificate", "privateKey"]),
    ].map((name) => setup.slot(name)),
    {
      path: "/etc/systemd/system/" + setupIngressUnit,
      mode: 0o644,
      gid: 0,
      maximum: 65536,
    },
  ];
  let override;

  // The observer reads the protected journal immediately before each policy
  // sample. Require an explicit enabled record even during a mixed generation.
  async function journal() {
    verify();
    override = undefined;
    online?.checkJournal(null);
    if (application || health) await recheck();
    const current = await reload.journal();
    if (current || application) {
      const policy = decodeIngressManagementRecord(await setup.read(record));
      verify();
      override = policy.disabledId !== undefined;
      if (override) deny();
    }
    online?.checkJournal(current);
    return current;
  }

  return {
    manualOverride() {
      verify();
      return override;
    },
    async read(request) {
      verify();
      const slot = slots.find((item) => isDeepStrictEqual(item, request));
      if (!slot || override !== false) deny();
      const value = await setup.read(slot);
      verify();
      if (
        stoppedUnit &&
        slot.path === "/etc/systemd/system/" + setupIngressUnit &&
        value !== stoppedUnit()
      )
        deny();
      online?.checkFile(slot, value);
      return value;
    },
    store: {
      journal,
      async saveJournal(next, prior) {
        const current = await journal();
        const phase = next.phase;
        if (application && !current) return application.prepare(next, reload);
        if (application?.allowIntent(current?.phase, phase))
          return reload.saveJournal(next);
        if (
          online &&
          current &&
          ((phase === "recording" && current.phase === "reloading") ||
            (phase === "committed" && current.phase === "recording") ||
            (phase === "rollback-reloading" &&
              (current.phase === "restoring" ||
                (current.phase === phase &&
                  isDeepStrictEqual(prior, current)))))
        )
          return reload.saveJournal(next, prior);
        if (
          !current ||
          ![
            "publishing",
            "reloading",
            "recording",
            "restoring-record",
          ].includes(current.phase) ||
          !(
            phase === "restoring" ||
            (phase === "restoring-record" && current.phase === "recording")
          )
        )
          deny();
        const intent = { ...current, phase };
        if (!isDeepStrictEqual(intent, next)) deny();
        return reload.saveJournal(intent);
      },
      async replace(entries, guard) {
        const current = await journal();
        if (typeof guard !== "function") deny();
        const replace = () =>
          reload.replace(entries, async () => {
            await guard();
            verify();
          });
        if (application && current?.phase === "prepared")
          return application.publish(replace);
        if (
          !["restoring-record", "restoring"].includes(current?.phase) &&
          !(online && current?.phase === "recording")
        )
          deny();
        return replace();
      },
      async clear() {
        const current = await journal();
        if (health && !online.verifiedHealth(current.phase)) deny();
        if (
          !["prepared", "publishing"].includes(current?.phase) &&
          !(
            online &&
            ["committed", "rollback-reloading"].includes(current?.phase)
          )
        )
          deny();
        return reload.clear();
      },
    },
  };
}

// The dedicated preload installs process guards before this call. Only an
// explicit, verified loan can replace fresh acquisition.
export async function prepareIngress(operation, admission) {
  const stopped = operation === "recover-stopped";
  const apply = operation === "apply";
  const health = admission?.health?.length
    ? pendingHealth(admission.health, stopped)
    : undefined;
  if (
    (arguments.length !== 1 && arguments.length !== 2) ||
    (!stopped && !apply && operation !== "recover-online") ||
    process.geteuid() !== 0 ||
    (health && apply)
  )
    deny();
  const select = stopped
    ? undefined
    : (await import("./ingress-runtime-online.mjs")).selectOnline;
  const loan =
    arguments.length === 2
      ? await inheritedIngressLoan(operation, admission)
      : undefined;
  const handle = loan
    ? loan.handle
    : await openHostMutationLockForPath(HOST_MUTATION_DIRECTORY, 0);
  const fd = handle.fd;
  let owner = loan && { fd, release: handle.close };
  let access, online;
  let invalidContinuity = false;
  let closed = false;
  let lent = false;
  let returned = false;

  function verifyLoan(requested) {
    loan?.verify(requested);
    // The verified /run lock must live on a volatile Linux tmpfs.
    if (
      health &&
      statfsSync(HOST_MUTATION_DIRECTORY + "/mutation.lock").type !== 0x01021994
    )
      deny();
    health?.verify();
  }

  function verify() {
    verifyLoan(operation);
    if (
      closed ||
      !lent ||
      returned ||
      owner?.fd !== fd ||
      handle.fd !== fd ||
      process.geteuid() !== 0
    )
      deny();
  }

  async function requireIdle(checks) {
    if (
      (await restoreInProgress(RESTORE_STATE, true)) ||
      (await checks.authenticationChangeStatus()) !== null
    )
      deny();
  }

  return {
    binding: undefined,
    invalidContinuity: () => invalidContinuity,
    host: {
      handle,
      inherited: Boolean(loan),
      verifyLoan: loan && verifyLoan,
      fstatSync,
      lstatSync,
    },
    acquire: loan
      ? undefined
      : async () => {
          if (
            closed ||
            owner ||
            globalThis[Symbol.for("latex-renderer.admission")] !== undefined
          )
            deny();
          owner = await acquireMutationLockOnHandle(handle);
          if (owner.fd !== fd || handle.fd !== fd) deny();
        },
    selectOnline: stopped
      ? undefined
      : async (checks, generation, lookup) => {
          loan?.verify(operation);
          if (
            !owner ||
            closed ||
            lent ||
            online ||
            apply !== (typeof lookup === "function")
          )
            deny();
          await requireIdle(checks);
          const gid = Number(fstatSync(fd, { bigint: true }).gid);
          const setup = installationStore(gid);
          async function recheck() {
            await checks.heldMutationIdentity("self", fd);
            await requireIdle(checks);
            verify();
          }
          const reload = ingressReloadStore(gid, setup, {
            fresh: apply || Boolean(health),
            health: health && {
              ...health,
              recheck,
              refusedContinuity() {
                invalidContinuity = true;
              },
            },
          });
          if (health && typeof reload.retain !== "function") deny();
          online = await select(gid, setup, reload, generation, verify, lookup);
          // Keep the original store's observed bytes through release evaluation.
          access = operationStore(setup, reload, verify, {
            online,
            health,
            recheck,
          });
          return apply
            ? online.application.binding
            : { automatic: online.automatic };
        },
    compose(
      createIngressReload,
      run,
      runtime,
      verification,
      stoppedUnit,
      checks,
    ) {
      loan?.verify(operation);
      const boot = stopped && Boolean(loan);
      if (
        closed ||
        !owner ||
        boot !== (typeof stoppedUnit === "function") ||
        (!stopped && !online) ||
        apply !== (typeof runtime.checkIngressCandidate === "function") ||
        apply !== (typeof runtime.port === "function")
      )
        deny();
      let opened = false;
      let bootStore;
      function open(gid) {
        verify();
        if (
          opened ||
          arguments.length !== 1 ||
          fstatSync(fd, { bigint: true }).gid !== BigInt(gid)
        )
          deny();
        opened = true;
        if (stopped) {
          const setup = installationStore(gid);
          const reload = ingressReloadStore(gid, setup, {
            fresh: boot,
            health: health && {
              ...health,
              async recheck() {
                await checks.heldMutationIdentity("self", fd);
                await requireIdle(checks);
                verifyLoan(operation);
              },
            },
          });
          if (health && (typeof reload.retain !== "function" || !checks))
            deny();
          access = operationStore(setup, reload, verify, { stoppedUnit });
          if (boot) bootStore = reload;
        }
        return { store: access.store, read: access.read };
      }
      const onlineAccess = apply
        ? {
            openApply: open,
            async checkIngressCandidate(input) {
              verify();
              if (!opened || arguments.length !== 1) deny();
              return online.application.candidate(
                runtime.checkIngressCandidate,
                access.store.journal,
                input,
              );
            },
          }
        : { openOnlineRecovery: open };
      const transaction = createIngressReload(
        () => (opened ? access.manualOverride() : undefined),
        {
          ...(stopped
            ? { run, openStoppedRecovery: open }
            : {
                ...online.compose(
                  run,
                  verification,
                  runtime.execFileSync,
                  Boolean(health),
                ),
                ...onlineAccess,
              }),
          euid: () => process.geteuid(),
          async acquireMutationLock() {
            if (lent) deny();
            lent = true;
            verify();
            return {
              fd,
              async release() {
                returned = true;
              },
            };
          },
          async openHostMutationLockForPath(directory, uid) {
            verify();
            if (directory !== HOST_MUTATION_DIRECTORY || uid !== 0) deny();
            const check = await openHostMutationLockForPath(
              HOST_MUTATION_DIRECTORY,
              0,
            );
            return {
              stat: () => check.stat({ bigint: true }),
              close: () => check.close(),
            };
          },
        },
      );
      if (apply) return { apply: () => transaction.apply() };
      return {
        async recover(beforeStart) {
          if (beforeStart !== stopped) deny();
          const result = await transaction.recover(stopped);
          if (!stopped && health && (!returned || !health.cleared())) deny();
          if (boot) {
            // Only an unpublished intent can disappear. Retain the exact
            // durable decision for a separate, post-start health check.
            loan.verify(operation);
            if (!returned || !bootStore) deny();
            const saved = await bootStore.journal();
            if (
              result === "unchanged"
                ? saved !== null
                : result !== "pending-health" ||
                  !["committed", "restoring", "rollback-reloading"].includes(
                    saved?.phase,
                  )
            )
              deny();
            if (health && saved) await bootStore.retain();
          }
          return result;
        },
      };
    },
    async close() {
      if (closed) return;
      closed = true;
      // Acquisition closes its own handle on failure. Admission failures
      // can leave the original handle open without an owner.
      try {
        online?.close();
      } finally {
        if (owner) await owner.release();
        else if (handle.fd !== -1) await handle.close();
      }
    },
  };
}
