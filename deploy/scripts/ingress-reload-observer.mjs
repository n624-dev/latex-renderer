import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import {
  decodeIngressManagementRecord,
  matchingIngressRecord,
  trustedIngressInstallation,
} from "../../packages/server-setup-core/src/ingress-management.mjs";
import { validateServerIngressReview } from "../../packages/server-setup-core/src/ingress-review.mjs";
import { validateServerIngressTls } from "../../packages/server-setup-core/src/ingress-tls.mjs";
import { standaloneTemplateVersion } from "../../packages/server-setup-core/src/public-routing-nginx.mjs";
import { serving } from "./ingress-worker-evidence.mjs";
import {
  armLegacyReload,
  legacyFileIdentity,
} from "./ingress-legacy-reload.mjs";
import {
  ingressInstallationEvidence,
  ingressService,
} from "./ingress-installation.mjs";
import {
  ingressReloadPair,
  validateIngressReloadJournal,
} from "./ingress-reload.mjs";
import { installationSnapshotDigest } from "./server-install-transaction.mjs";
import { lanConfiguration } from "./ingress-lan-configuration.mjs";
import { setupIngressUnit } from "./server-setup-units.mjs";

function requireEvidence(condition) {
  if (!condition) throw new Error("Unverified ingress evidence");
}

async function tlsDigest(io, { installation: { ingress }, store, lanConfig }) {
  const hash = createHash("sha256");
  if (ingress.tlsProvider === "automatic") {
    // Installed LAN policy only. No bridge contact or startup assertion.
    requireEvidence(
      lanConfig === JSON.stringify(lanConfiguration(ingress)) + "\n",
    );
    return hash.update(lanConfig).digest("hex");
  }
  const certificate = Buffer.from(await io.read(store.slot("certificate")));
  const key = Buffer.from(await io.read(store.slot("privateKey")));
  try {
    validateServerIngressTls(ingress, certificate, key);
    return hash.update(certificate).update("\0").update(key).digest("hex");
  } finally {
    key.fill(0);
  }
}

// Inject trusted reads, command runner, procfs, account/interface lookup and
// the reload store's journal reader for one locked transaction. No defaults
// run privileged commands. Generation identifies processes, never loaded bytes.
export function ingressReloadObserver(
  io,
  { verifyIngressInterface, verifyServingRoutes },
) {
  let last, master;
  let pending, witnessed, rollbackFile;
  const starts = new Map();
  const challenges = new Set();

  const now = io.now ?? (() => globalThis.performance.now());
  const pause = io.pause ?? delay;
  let starting = io.postStart === true;

  // The injected command runner must enforce timeout even for sync calls.
  // Share one deadline across both full samples and the final signal guard.
  function budget() {
    const until = now() + 12000;
    function remaining() {
      const ms = Math.floor(until - now());
      requireEvidence(ms > 0);
      return ms;
    }
    function run(path, args) {
      const result = io.run(path, args, {
        timeout: Math.min(5000, remaining()),
      });
      remaining();
      return result;
    }
    return { run, remaining };
  }

  async function sample(beforeStart, run) {
    requireEvidence(
      typeof beforeStart === "boolean" && typeof io.read === "function",
    );
    const saved = await io.journal();
    const journal = saved === null ? null : validateIngressReloadJournal(saved);
    const source = await ingressInstallationEvidence(
      io.manualOverride(),
      { read: io.read, run },
      beforeStart,
    );
    const evidence = {
      ...source.installation,
      tlsSha256: await tlsDigest(io, source),
    };
    const { ingress, config, record } = evidence;
    if (journal) ingressReloadPair(journal, evidence, beforeStart);
    else
      requireEvidence(
        trustedIngressInstallation(evidence, beforeStart) &&
          record &&
          matchingIngressRecord(ingress, config.contents) === record.contents,
      );
    if (!beforeStart) {
      requireEvidence(typeof verifyServingRoutes === "function");
      const interfaces = io.interfaces();
      requireEvidence(interfaces);
      verifyIngressInterface(ingress, interfaces);
    }
    let fileIdentity;
    if (
      !beforeStart &&
      (journal?.phase === "rollback-reloading" ||
        (journal?.phase === "restoring" &&
          config.contents === journal.before.nginx))
    ) {
      const slot = source.store.slot("nginx");
      const identity = () =>
        legacyFileIdentity(io.proc, source.identity.pid, slot.path);
      fileIdentity = identity();
      rollbackFile ??= fileIdentity;
      requireEvidence(
        fileIdentity === rollbackFile &&
          (await io.read(slot)) === journal.before.nginx &&
          identity() === fileIdentity,
      );
    }
    return {
      evidence,
      fileIdentity,
      identity: source.identity,
      account: beforeStart ? undefined : io.identity(run),
      journal,
    };
  }

  function observe(source, allowDrain = true) {
    if (source.fileIdentity)
      requireEvidence(
        legacyFileIdentity(
          io.proc,
          source.identity.pid,
          source.evidence.config.path,
        ) === source.fileIdentity,
      );
    const workers = serving(io.proc, source, allowDrain);
    for (const { worker, workerStart, ...owner } of workers) {
      master ??= owner;
      requireEvidence(isDeepStrictEqual(master, owner));
      for (const [id, start] of [
        [owner.pid, owner.masterStart],
        [worker, workerStart],
      ]) {
        requireEvidence(!starts.has(id) || starts.get(id) === start);
        starts.set(id, start);
      }
    }
    return workers;
  }

  // Poll process and file identities without repeating systemd calls.
  // After overlap the survivor must be one of
  // the two verified workers. Never retry failed reads or trust checks.
  async function selectWorker(current, clock, transition, workers, handoff) {
    const { journal } = current;
    const replace = transition === "replace" || transition === "route";
    if (replace)
      requireEvidence(
        journal &&
          [
            "reloading",
            "recording",
            "committed",
            "rollback-reloading",
          ].includes(journal.phase),
      );
    const baseline = journal?.rollbackGeneration ?? journal?.previousGeneration;
    let overlap;
    for (let elapsed = 0; ;) {
      const remaining = clock.remaining();
      const hashes = workers.map(installationSnapshotDigest);
      if (overlap)
        requireEvidence(hashes.every((hash) => overlap.includes(hash)));
      if (workers.length === 1) {
        const unchanged = hashes[0] === baseline;
        requireEvidence(!overlap || !replace || !unchanged);
        // A verified unchanged worker at timeout is useful only to decide
        // whether to roll back or retry a lost rollback signal.
        if (
          transition !== "replace" ||
          !unchanged ||
          elapsed >= 10000 ||
          remaining <= 2000
        )
          return workers[0];
      } else {
        if (replace) requireEvidence(hashes.includes(baseline));
        if (transition === "route") return null;
        requireEvidence(
          (transition === "replace" || transition === "settle") &&
            elapsed < 10000 &&
            remaining > 2000,
        );
        if (!overlap && handoff)
          handoff.successor = handoff.confirm.overlap(workers);
        overlap ??= hashes;
      }
      const interval = handoff && !overlap && elapsed < 300 ? 10 : 100;
      elapsed += interval;
      await pause(interval);
      clock.remaining();
      workers = observe(current, !handoff || !!overlap);
    }
  }

  async function stable(beforeStart, clock, transition = "strict") {
    const current = await sample(beforeStart, clock.run);
    const confirm = async () => {
      requireEvidence(
        isDeepStrictEqual(current, await sample(beforeStart, clock.run)),
      );
      clock.remaining();
    };
    if (beforeStart) {
      await confirm();
      return current;
    }
    // Type=simple can be active just before the first worker forks. Only
    // wait on an empty child list for the already checked service. No retry
    // of a failed read, changed invocation, route check or reload.
    if (starting) {
      starting = false;
      const { pid } = current.identity;
      const path = `/proc/${pid}/task/${pid}/children`;
      for (
        let attempt = 0;
        io.proc.readFileSync(path, "utf8") === "";
        attempt++
      ) {
        requireEvidence(attempt < 20 && clock.remaining() > 100);
        await pause(100);
      }
      clock.remaining();
    }
    let generation = await selectWorker(
      current,
      clock,
      transition,
      observe(current),
    );
    if (!generation) return { ...current, generation: null };
    await confirm();
    let checked = observe(current);
    // A late forward signal can arrive between the two readings as we
    // prepare to restore. Allow one drain within the original deadline.
    if (transition === "settle" && checked.length === 2) {
      requireEvidence(
        checked.some((worker) => isDeepStrictEqual(worker, generation)),
      );
      generation = await selectWorker(current, clock, transition, checked);
      await confirm();
      checked = observe(current);
    }
    requireEvidence(isDeepStrictEqual([generation], checked));
    clock.remaining();
    return withGeneration(current, generation);
  }

  function withGeneration(current, generation) {
    return {
      ...current,
      generation,
      evidence: {
        ...current.evidence,
        generationSha256: installationSnapshotDigest(generation),
      },
    };
  }

  // Sample procfs immediately after systemctl returns. Full installation
  // reads can take longer than Nginx keeps both listeners open.
  async function replacement(handoff, clock) {
    const { source } = handoff;
    const generation = await selectWorker(
      source,
      clock,
      "replace",
      observe(source, false),
      handoff,
    );
    const current = await stable(false, clock);
    requireEvidence(
      isDeepStrictEqual(current, withGeneration(source, generation)),
    );
    if (isDeepStrictEqual(handoff.successor, generation)) {
      handoff.confirm.settled();
      witnessed = { current, remaining: clock.remaining };
    }
    return current;
  }

  function reviewedWorker({ evidence, generation, journal }, review, version) {
    requireEvidence(journal && isDeepStrictEqual(review, evidence.ingress));
    const target =
      journal.phase === "rollback-reloading" ? journal.before : journal.after;
    requireEvidence(
      target.nginx === evidence.config.contents &&
        decodeIngressManagementRecord(target.ingressManagement)
          .templateVersion === version,
    );
    const { generationSha256 } = evidence;
    if (
      !generation ||
      generationSha256 ===
        (journal.rollbackGeneration ?? journal.previousGeneration)
    )
      return null;
    return { generationSha256, uid: generation.uid, worker: generation.worker };
  }

  return {
    // Only the initial wait may retry overlap. Once a connection is made,
    // the verifier requires the same worker through the final response.
    /** @returns {Promise<{generationSha256: string, uid: number, worker: number} | null>} */
    async routeWorker(review, version) {
      last = undefined;
      try {
        return reviewedWorker(
          await stable(false, budget(), "route"),
          review,
          version,
        );
      } catch {
        // Privileged reader errors can contain private installation details.
        throw new Error("Cannot verify serving worker");
      }
    },
    async probe(review, challenge, version) {
      last = undefined;
      const handoff = witnessed;
      witnessed = undefined;
      try {
        const legacy = handoff?.current;
        handoff?.remaining();
        requireEvidence(
          (legacy
            ? version !== standaloneTemplateVersion &&
              version ===
                decodeIngressManagementRecord(
                  legacy.journal.before.ingressManagement,
                ).templateVersion
            : version === standaloneTemplateVersion) &&
            typeof challenge === "string" &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
              challenge,
            ) &&
            !challenges.has(challenge),
        );
        challenges.add(challenge);
        const clock = budget();
        let pinned = legacy;
        const result = await verifyServingRoutes(review, version, {
          ...io,
          async routeWorker(validated) {
            const current = await stable(false, clock, "route");
            const worker = reviewedWorker(current, validated, version);
            // The transaction has already waited for a replacement. Even a
            // valid change of journal phase or file pair invalidates this run.
            requireEvidence(
              worker &&
                isDeepStrictEqual(
                  validateServerIngressReview(review),
                  validated,
                ),
            );
            pinned ??= current;
            requireEvidence(isDeepStrictEqual(current, pinned));
            return worker;
          },
        });
        clock.remaining();
        const target = legacy ? pinned.journal.before : pinned.journal.after;
        requireEvidence(
          result.routesVerified === true &&
            (legacy || result.templateVerified === true) &&
            result.generationSha256 === pinned.evidence.generationSha256 &&
            target.nginx === pinned.evidence.config.contents,
        );
        // Journal validation regenerated or recognized these exact bytes.
        return {
          challenge,
          generationSha256: result.generationSha256,
          routesVerified: result.routesVerified,
          configSha256: createHash("sha256").update(target.nginx).digest("hex"),
        };
      } catch {
        throw new Error("Cannot verify loaded ingress template");
      }
    },
    /** @returns {Promise<Awaited<ReturnType<typeof ingressInstallationEvidence>>["installation"] & {tlsSha256: string, generationSha256?: string}>} */
    async inspect(beforeStart = false, transition = "strict") {
      last = undefined;
      const handoff = pending;
      pending = witnessed = undefined;
      try {
        const current =
          handoff && !beforeStart && transition === "replace"
            ? await replacement(handoff, handoff.clock)
            : await stable(beforeStart, budget(), transition);
        const { journal, evidence } = current;
        if (
          !beforeStart &&
          transition === "strict" &&
          (journal?.phase === "reloading" ||
            journal?.phase === "rollback-reloading") &&
          evidence.generationSha256 ===
            (journal.rollbackGeneration ?? journal.previousGeneration)
        )
          last = installationSnapshotDigest(current);
        return current.evidence;
      } catch {
        throw new Error("Cannot verify ingress installation");
      }
    },
    async reload(unit) {
      const expected = last;
      last = undefined;
      pending = witnessed = undefined;
      try {
        requireEvidence(unit === setupIngressUnit && expected);
        const clock = budget();
        const current = await stable(false, clock);
        requireEvidence(
          installationSnapshotDigest(current) === expected &&
            isDeepStrictEqual(
              ingressService(clock.run, current.evidence.config.path, false),
              current.identity,
            ) &&
            isDeepStrictEqual(observe(current), [current.generation]) &&
            io.manualOverride() === false,
        );
        const confirm =
          current.journal.phase === "rollback-reloading"
            ? armLegacyReload(io.proc, current)
            : null;
        requireEvidence(
          (await clock.run("/usr/bin/systemctl", [
            "reload",
            setupIngressUnit,
          ])) === "",
        );
        clock.remaining();
        if (confirm) pending = { source: current, confirm, clock: budget() };
      } catch {
        throw new Error("Dedicated ingress reload failed");
      }
    },
  };
}
