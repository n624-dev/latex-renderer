import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { URL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { backupScheduleChanged } from "../../packages/server-setup-core/src/backup-schedule.mjs";
import {
  importServerSetupReview,
  parseEnvironmentFile,
  patchServerSetupReview,
} from "../../packages/server-setup-core/src/index.mjs";
import { installationSnapshotDigest } from "./server-install-transaction.mjs";
import { ingressListenerChanged } from "./server-setup-network.mjs";

// Inputs are private installation snapshots. Keep parser diagnostics, including
// JSON excerpts and environment field names, inside this boundary.
function checked(operation) {
  try {
    return operation();
  } catch {
    throw new Error("Invalid public address return");
  }
}

function requireEvidence(valid) {
  if (!valid) throw new Error();
}

function snapshot(contents) {
  requireEvidence(
    typeof contents === "string" && Buffer.byteLength(contents) <= 128 * 1024,
  );
  const review = importServerSetupReview(contents);
  const { ingress } = review.deployment;
  requireEvidence(
    ingress?.mode === "standalone" &&
      ingress.tlsProvider === "custom" &&
      new URL(ingress.publicOrigin).port !== "0" &&
      review.runtime.limits.jobTimeoutSeconds <= 840,
  );
  // Bind literal origins too. The profile importer normalizes URL aliases.
  const values = parseEnvironmentFile(contents);
  for (const key of ["PUBLIC_ORIGIN", "RENDERER_PUBLIC_URL", "ADMIN_API_URL"])
    if (values.has(key))
      requireEvidence(values.get(key) === ingress.publicOrigin);
  return review;
}

// Rebuild from today's settings. This scope preserves Admin API publication,
// the renderer URL invariant and all unrelated settings, including omissions.
function destination(current, publicOrigin) {
  requireEvidence(
    typeof publicOrigin === "string" &&
      publicOrigin !== current.deployment.ingress.publicOrigin,
  );
  const candidate = patchServerSetupReview(
    current,
    { publicOrigin },
    "ingress",
    {
      preserveOmittedIdle: true,
    },
  );
  requireEvidence(
    !ingressListenerChanged(
      current.deployment.ingress,
      candidate.deployment.ingress,
    ) &&
      isDeepStrictEqual(candidate.deployment.ingress, {
        ...current.deployment.ingress,
        publicOrigin,
      }) &&
      Boolean(candidate.deployment.authentication.deployment.adminApiUrl) ===
        Boolean(current.deployment.authentication.deployment.adminApiUrl) &&
      isDeepStrictEqual(candidate, {
        ...current,
        deployment: candidate.deployment,
      }) &&
      isDeepStrictEqual(
        candidate.deployment.authentication.authentication,
        current.deployment.authentication.authentication,
      ),
  );
  return candidate;
}

// Only the hostname may come from the operation. Derive every other field
// from the installation under the lock, including omitted idle settings.
export function hostnameCandidate(environment, publicOrigin) {
  return checked(() => destination(snapshot(environment), publicOrigin));
}

function binding(review) {
  return {
    deployment: review.deployment,
    databasePath: review.runtime.databasePath,
    storageRoot: review.runtime.storageRoot,
    trustLoopbackProxy: review.operator?.trustLoopbackProxy ?? false,
  };
}

// Authority comes from the protected slot. The transaction ID distinguishes
// repeated changes between the same origins, even on the same machine.
function recordFor(machineId, generation, current, target) {
  requireEvidence(
    typeof machineId === "string" &&
      /^(?!0{32})[a-f0-9]{32}$/.test(machineId) &&
      typeof generation === "string" &&
      /^[a-f0-9]{48}$/.test(generation),
  );
  return Object.freeze({
    format: 1,
    generation,
    previousOrigin: target.deployment.ingress.publicOrigin,
    bindingSha256: installationSnapshotDigest({
      machineId,
      generation,
      current: binding(current),
      destination: binding(target),
    }),
  });
}

const serialize = (record) => JSON.stringify(record) + "\n";

export function encodePublicAddressReturn(
  machineId,
  generation,
  before,
  after,
) {
  return checked(() => {
    const previous = snapshot(before);
    const current = snapshot(after);
    const target = destination(
      current,
      previous.deployment.ingress.publicOrigin,
    );
    // Never silently retain a partial return for a combined policy change.
    requireEvidence(
      previous.runtime.rendererImage === current.runtime.rendererImage &&
        !backupScheduleChanged(before, after) &&
        isDeepStrictEqual(binding(previous), binding(target)),
    );
    return serialize(recordFor(machineId, generation, current, target));
  });
}

function reconstruct(contents, machineId, environment) {
  requireEvidence(
    typeof contents === "string" && Buffer.byteLength(contents) <= 1024,
  );
  const { generation, previousOrigin } = JSON.parse(contents);
  const current = snapshot(environment);
  const target = destination(current, previousOrigin);
  const record = recordFor(machineId, generation, current, target);
  // Exact encoding rejects duplicate keys, extra fields and unknown versions.
  requireEvidence(serialize(record) === contents);
  return { record, current, target };
}

export function decodePublicAddressReturn(contents, machineId, environment) {
  return checked(() => reconstruct(contents, machineId, environment).record);
}

// A repeated review must still refer to the same generation and both exact
// setup reviews. Host evidence and fresh approval remain separate requirements.
export function planPublicAddressReturn(
  contents,
  machineId,
  environment,
  expectedReviewSha256,
) {
  return checked(() => {
    const { record, current, target } = reconstruct(
      contents,
      machineId,
      environment,
    );
    const recordSha256 = createHash("sha256").update(contents).digest("hex");
    const reviewSha256 = installationSnapshotDigest({
      recordSha256,
      current,
      target,
    });
    if (expectedReviewSha256 !== undefined)
      requireEvidence(reviewSha256 === expectedReviewSha256);
    return Object.freeze({
      readyForApply: false,
      currentOrigin: current.deployment.ingress.publicOrigin,
      patch: Object.freeze({ publicOrigin: record.previousOrigin }),
      recordSha256,
      reviewSha256,
    });
  });
}
