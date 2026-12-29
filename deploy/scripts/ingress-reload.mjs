import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  classifyIngressManagement,
  decodeIngressManagementRecord,
  generateManagedIngressFiles,
  matchingIngressRecord,
  trustedIngressInstallation,
} from "../../packages/server-setup-core/src/ingress-management.mjs";
import { validateServerIngressReview } from "../../packages/server-setup-core/src/ingress-review.mjs";
import { setupIngressUnit } from "./server-setup-units.mjs";

// Each intent admits only the pairs on either side of its single rename.
// "mixed" always means new Nginx bytes with the original management record.
const allowed = {
  prepared: ["before"],
  publishing: ["before", "mixed"],
  reloading: ["mixed"],
  recording: ["mixed", "after"],
  committed: ["after"],
  "restoring-record": ["after", "mixed"],
  restoring: ["mixed", "before"],
  "rollback-reloading": ["before"],
};
const digest = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

// Reconstruct both records and the target. Even a self-consistent hash of
// arbitrary Nginx text is insufficient authority for a recovery write.
export function validateIngressReloadJournal(value) {
  const { phase, rendererGid, tlsSha256, previousGeneration, before } = value;
  if (
    typeof phase !== "string" ||
    !Object.hasOwn(allowed, phase) ||
    !Number.isSafeInteger(rendererGid) ||
    rendererGid <= 0 ||
    rendererGid >= 0xffffffff ||
    !digest(tlsSha256) ||
    !digest(previousGeneration) ||
    (phase === "rollback-reloading" && !digest(value.rollbackGeneration)) ||
    typeof before?.nginx !== "string" ||
    Buffer.byteLength(before.nginx) > 65536
  )
    throw new Error("Invalid ingress reload journal");
  const ingress = validateServerIngressReview(value.ingress);
  const after = generateManagedIngressFiles(ingress);
  const ingressManagement = matchingIngressRecord(ingress, before.nginx);
  const journal = {
    format: 1,
    kind: "ingress-reload",
    phase,
    rendererGid,
    tlsSha256,
    previousGeneration,
    ingress,
    before: { nginx: before.nginx, ingressManagement },
    after,
    ...(phase === "rollback-reloading"
      ? { rollbackGeneration: value.rollbackGeneration }
      : {}),
  };
  if (
    !ingressManagement ||
    before.nginx === after.nginx ||
    !isDeepStrictEqual(value, journal)
  )
    throw new Error("Invalid ingress reload snapshots");
  return journal;
}

class Drift extends Error {
  constructor(message = "Ingress changed outside transaction") {
    super(message);
  }
}

export function ingressReloadPair(journal, current, beforeStart) {
  const { ingress, before, after } = journal;
  const pairs = { before, mixed: { ...before, nginx: after.nginx }, after };
  const pair = allowed[journal.phase].find(
    (name) =>
      current.config?.contents === pairs[name].nginx &&
      current.record?.contents === pairs[name].ingressManagement,
  );
  if (
    !pair ||
    !trustedIngressInstallation(current, beforeStart) ||
    current.rendererGid !== journal.rendererGid ||
    current.tlsSha256 !== journal.tlsSha256 ||
    !isDeepStrictEqual(validateServerIngressReview(current.ingress), ingress)
  )
    throw new Drift();
  return pair;
}

function transaction(store, host, initial, beforeStart) {
  let journal = initial;
  let writing;
  const { ingress, before, after, previousGeneration } = journal;

  async function unchanged() {
    if (!isDeepStrictEqual(await store.journal(), journal)) throw new Drift();
  }

  async function save(phase, rollbackGeneration) {
    await unchanged();
    writing = validateIngressReloadJournal({
      ...journal,
      phase,
      ...(rollbackGeneration === undefined ? {} : { rollbackGeneration }),
    });
    if (journal.phase === "rollback-reloading")
      await store.saveJournal(writing, journal);
    else await store.saveJournal(writing);
    journal = writing;
    writing = undefined;
  }

  async function inspect(expected, generation, transition) {
    await unchanged();
    let current;
    if (transition) {
      // An unsafe or unresolved transition cannot authorize rollback writes.
      try {
        current = await host.inspect(false, transition);
      } catch {
        throw new Drift("Cannot verify ingress worker transition");
      }
      await unchanged();
    } else current = await host.inspect(beforeStart);
    const pair = ingressReloadPair(journal, current, beforeStart);
    if (expected && pair !== expected) throw new Drift();
    if (generation && current.generationSha256 !== generation) {
      if (pair === "before") throw new Drift();
      throw new Error("Ingress generation changed during verification");
    }
    return { pair, generation: current.generationSha256 };
  }

  const settled = (pair) =>
    inspect(pair, undefined, beforeStart ? undefined : "settle");
  const replacement = (pair) =>
    inspect(pair, undefined, beforeStart ? undefined : "replace");

  async function bridge() {
    if (
      ingress.tlsProvider === "automatic" &&
      (await host.checkLanBridge(ingress))?.coverage !== "verified"
    )
      throw new Error("Unverified LAN bridge");
  }

  // Probe a fresh connection to the serving generation. The adapter binds
  // the challenge, loaded configuration and route checks to the same worker.
  async function verify(target, { pair, generation }) {
    const baseline =
      target === after ? previousGeneration : journal.rollbackGeneration;
    if (!digest(baseline) || !digest(generation) || generation === baseline)
      throw new Error("Ingress worker was not replaced");
    await bridge();
    const challenge = randomUUID();
    const record = decodeIngressManagementRecord(target.ingressManagement);
    const proof = await host.probe(ingress, challenge, record.templateVersion);
    if (
      proof?.challenge !== challenge ||
      proof.routesVerified !== true ||
      proof.configSha256 !== record.configSha256 ||
      proof.generationSha256 !== generation
    )
      throw new Error("Unverified serving ingress generation");
    await inspect(pair, generation);
  }

  async function rollbackReload() {
    if (beforeStart) {
      await inspect("before");
      return "pending-health";
    }
    // A prior process cannot pass on a live observation of the handoff.
    // Drain any interrupted attempt, then bind one new guarded signal.
    const { generation } =
      journal.phase === "rollback-reloading"
        ? await replacement("before")
        : await settled("before");
    if (!digest(generation)) throw new Drift();
    if (generation !== journal.rollbackGeneration)
      await save("rollback-reloading", generation);
    await inspect("before", journal.rollbackGeneration);
    await host.reload(setupIngressUnit);
    await verify(before, await replacement("before"));
    await store.clear();
    return "restored";
  }

  async function restore() {
    if (journal.phase === "rollback-reloading") return rollbackReload();
    let { pair } =
      journal.phase === "prepared" ? await inspect("before") : await settled();
    if (pair === "before" && journal.phase !== "restoring") {
      await store.clear();
      return "unchanged";
    }
    if (pair === "after") {
      if (journal.phase !== "restoring-record") await save("restoring-record");
      await store.replace({ ingressManagement: before.ingressManagement }, () =>
        settled("after"),
      );
      ({ pair } = await settled("mixed"));
    }
    if (journal.phase !== "restoring") await save("restoring");
    if (pair === "mixed")
      await store.replace({ nginx: before.nginx }, () => settled("mixed"));
    return rollbackReload();
  }

  async function finish() {
    const current = await replacement();
    const { pair, generation } = current;
    await verify(after, current);
    if (pair === "mixed") {
      if (journal.phase !== "recording") await save("recording");
      await store.replace({ ingressManagement: after.ingressManagement }, () =>
        inspect("mixed", generation),
      );
      await inspect("after", generation);
    }
    await save("committed");
    await inspect("after", generation);
    await store.clear();
    return "committed";
  }

  // On a failed journal write the rename may already have happened. Only
  // resume from the durable phase of this exact transaction. Never undo a
  // durable commit because cleanup or its acknowledgement failed.
  async function failed(error) {
    if (error instanceof Drift || journal.phase === "committed") throw error;
    const saved = await store.journal();
    if (
      !isDeepStrictEqual(saved, journal) &&
      !isDeepStrictEqual(saved, writing)
    )
      throw new Drift();
    journal = validateIngressReloadJournal(saved);
    if (journal.phase === "committed") throw error;
    return restore();
  }

  return {
    async publish() {
      try {
        await inspect("before", previousGeneration);
        // The existing candidate check resolves void or throws.
        if ((await host.checkCandidate(ingress)) !== undefined)
          throw new Error("Unexpected candidate result");
        await inspect("before", previousGeneration);
        await store.replace({ nginx: after.nginx }, async () => {
          await bridge();
          await inspect("before", previousGeneration);
          await save("publishing");
          await inspect("before", previousGeneration);
        });
        await inspect("mixed");
        await save("reloading");
        await inspect("mixed", previousGeneration);
        await host.reload(setupIngressUnit);
        return await finish();
      } catch (error) {
        await failed(error);
        throw error;
      }
    },
    async recover() {
      if (journal.phase === "committed") {
        const current = await replacement("after");
        if (beforeStart) return "pending-health";
        await verify(after, current);
        await store.clear();
        return "committed";
      }
      if (!beforeStart && ["reloading", "recording"].includes(journal.phase)) {
        try {
          return await finish();
        } catch (error) {
          return failed(error);
        }
      }
      return restore();
    },
  };
}

/**
 * Inject withHostMutationLock (or its already-held scope) once per entry.
 * The store has a private reload journal and ServerInstallStore.replace
 * semantics. inspect returns management evidence plus verified TLS input
 * and live worker identity digests. No host operations are wired here.
 * @returns {{
 *   apply(): Promise<"unchanged" | "committed">,
 *   recover(beforeStart?: boolean): Promise<"idle" | "unchanged" | "pending-health" | "restored" | "committed">
 * }}
 */
export function ingressReload(store, host) {
  return {
    apply: () =>
      host.lock(async () => {
        if ((await store.journal()) !== null)
          throw new Error("Recover ingress reload first");
        const evidence = await host.inspect(false);
        if (classifyIngressManagement(evidence).status !== "managed")
          throw new Error("Managed ingress required");
        const ingress = validateServerIngressReview(evidence.ingress);
        const after = generateManagedIngressFiles(ingress);
        if (evidence.config.contents === after.nginx) return "unchanged";
        const journal = validateIngressReloadJournal({
          format: 1,
          kind: "ingress-reload",
          phase: "prepared",
          rendererGid: evidence.rendererGid,
          tlsSha256: evidence.tlsSha256,
          previousGeneration: evidence.generationSha256,
          ingress,
          before: {
            nginx: evidence.config.contents,
            ingressManagement: evidence.record.contents,
          },
          after,
        });
        await store.saveJournal(journal);
        return transaction(store, host, journal, false).publish();
      }),
    recover: (beforeStart = false) =>
      host.lock(async () => {
        const saved = await store.journal();
        if (saved === null) return "idle";
        const journal = validateIngressReloadJournal(saved);
        return transaction(store, host, journal, beforeStart).recover();
      }),
  };
}
