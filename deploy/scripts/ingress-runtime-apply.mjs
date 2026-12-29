import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { matchingIngressRecord } from "../../packages/server-setup-core/src/ingress-management.mjs";
import { ingressIdentity } from "./ingress-candidate-host.mjs";
import { probeIngressCandidate } from "./ingress-candidate-probe.mjs";
import { ingressGroup } from "./ingress-installation.mjs";
import { checkRuntimeParent } from "./mutation-lock.mjs";

function deny() {
  throw new Error("Unverified ingress publication");
}

// Host snapshot only. Keep the admission pair independent of the objects
// returned to the release. Its observer must also prove the live service,
// account, TLS inputs and worker before the transaction can be prepared.
export async function selectApply(setup, review, gid, lookup) {
  const nginx = setup.slot("nginx");
  const record = setup.slot("ingressManagement");
  const before = {
    nginx: await setup.read(nginx),
    ingressManagement: await setup.read(record),
  };
  if (
    !before.nginx ||
    !before.ingressManagement ||
    matchingIngressRecord(review, before.nginx) !== before.ingressManagement ||
    ingressGroup(lookup) !== gid
  )
    deny();
  const { uid } = ingressIdentity(lookup, gid);
  let prepared,
    passed = false,
    publishing = false,
    published = false;
  function match(journal) {
    if (
      !isDeepStrictEqual(journal.ingress, review) ||
      !isDeepStrictEqual(journal.before, before)
    )
      deny();
  }
  return {
    binding: {
      automatic: review.tlsProvider === "automatic",
      uid,
      gid,
      candidate: {
        review,
        io: fs,
        signals: process,
        checkRuntimeParent,
        probe: probeIngressCandidate,
      },
    },
    checkInitial(slot, value) {
      if (
        (slot.path === nginx.path && value !== before.nginx) ||
        (slot.path === record.path && value !== before.ingressManagement)
      )
        deny();
    },
    async prepare(next, reload) {
      if (prepared || next.phase !== "prepared") deny();
      match(next);
      await reload.saveJournal(next);
      prepared = await reload.journal();
      if (!isDeepStrictEqual(prepared, next)) deny();
    },
    async candidate(check, journal, input) {
      if (
        !prepared ||
        passed ||
        !isDeepStrictEqual(review, input) ||
        !isDeepStrictEqual(await journal(), prepared)
      )
        deny();
      if ((await check(review)) !== undefined) deny();
      if (!isDeepStrictEqual(await journal(), prepared)) deny();
      passed = true;
    },
    async publish(replace) {
      if (!passed || publishing || published) deny();
      publishing = true;
      try {
        await replace();
        published = true;
      } finally {
        publishing = false;
      }
    },
    allowIntent(from, to) {
      return (
        passed &&
        ((publishing && from === "prepared" && to === "publishing") ||
          (published && from === "publishing" && to === "reloading"))
      );
    },
    canReload: () => passed && published,
  };
}
