import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { writeAtomic } from "./durable-storage.mjs";
import { isMainModule } from "./is-main-module.mjs";

export const normalUpdateModes = Object.freeze([
  "daily",
  "weekly",
  "monthly",
  "manual",
]);

export const freshImageUpdatePolicy = Object.freeze({
  normalAutoUpdateMode: "weekly",
  securityAutoUpdateEnabled: true,
});

export function initialImageUpdateEnvironment(policy) {
  return {
    IMAGE_MANAGER_INITIAL_NORMAL_AUTO_UPDATE_MODE: policy.normalAutoUpdateMode,
    IMAGE_MANAGER_INITIAL_SECURITY_AUTO_UPDATE_ENABLED: String(
      policy.securityAutoUpdateEnabled,
    ),
  };
}

export function installedImageUpdatePolicy(environment) {
  const mode = environment.IMAGE_MANAGER_INITIAL_NORMAL_AUTO_UPDATE_MODE;
  const enabled =
    environment.IMAGE_MANAGER_INITIAL_SECURITY_AUTO_UPDATE_ENABLED;
  if (!normalUpdateModes.includes(mode) || !["true", "false"].includes(enabled))
    return null;
  return {
    normalAutoUpdateMode: mode,
    securityAutoUpdateEnabled: enabled === "true",
  };
}

export function imageUpdatePolicyNeedsInitialization(
  state,
  placeholder = false,
) {
  const desired = state?.desired;
  // Older Runtime preparation could write an empty state before setup committed.
  // A running installation or a saved choice takes precedence over setup.
  return (
    !state?.current &&
    !state?.previous &&
    (placeholder || !state?.lastOperationId) &&
    desired?.normalAutoUpdateMode == null &&
    desired?.securityAutoUpdateEnabled == null &&
    !desired?.autoUpdate &&
    (desired?.selector == null ||
      (desired.selector.mode === "latest" && desired.selector.value == null))
  );
}

export function effectiveNormalUpdateMode(desired) {
  if (normalUpdateModes.includes(desired.normalAutoUpdateMode))
    return desired.normalAutoUpdateMode;
  return desired.normalAutoUpdateMode == null
    ? legacyNormalUpdateMode(desired)
    : "manual";
}

function legacyNormalUpdateMode(desired) {
  return desired.autoUpdate === true && desired.selector?.mode === "latest"
    ? "daily"
    : "manual";
}

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const operationPattern = /^imgop_(\d{13})_[a-z0-9]{1,16}$/;

// Selector modes that some supported older managers reject.
const digestPinnedModes = ["monthly", "revision"];

function pinRuntimeSelector(runtime) {
  if (!digestPinnedModes.includes(runtime?.selector?.mode)) return runtime;
  if (!digestPattern.test(runtime.baseDigest ?? ""))
    throw new Error(
      `The ${runtime.selector.mode} TeX Runtime has no verified Base digest`,
    );
  // Older managers understand digest selectors and preserve period metadata.
  return {
    ...runtime,
    selector: { mode: "digest", value: runtime.baseDigest },
    periodSelector: runtime.selector,
  };
}

export function normalizeImageSelectors(state) {
  const current = pinRuntimeSelector(state.current);
  const previous = pinRuntimeSelector(state.previous);
  let desired = state.desired;
  if (digestPinnedModes.includes(desired?.selector?.mode)) {
    const selected = [current, previous].find(
      (runtime) =>
        runtime?.selector?.mode === "digest" &&
        runtime.periodSelector?.mode === desired.selector.mode &&
        runtime.periodSelector.value === desired.selector.value,
    );
    if (!selected)
      throw new Error(
        `Saved ${desired.selector.mode} TeX selection has no verified Base digest`,
      );
    desired = {
      ...desired,
      periodSelector: desired.selector,
      selector: selected.selector,
    };
  }
  if (
    current === state.current &&
    previous === state.previous &&
    desired === state.desired
  )
    return state;
  return { ...state, current, previous, desired };
}

export function recordImageUpdatePolicyCheckpoint(state) {
  if (!normalUpdateModes.includes(state.desired?.normalAutoUpdateMode)) return;
  state.normalUpdatePolicyCheckpoint = {
    operationId: state.lastOperationId ?? null,
    selector: state.desired.selector,
    autoUpdate: state.desired.autoUpdate,
  };
}

async function legacySelectionSucceeded(
  operationsRoot,
  checkpoint,
  interruptedOperationId,
) {
  const cutoff = operationPattern.exec(checkpoint.operationId)?.[1] ?? "";
  // Refresh, reconcile and cleanup can replace lastOperationId after an
  // owner has selected an image. Look back to the last policy-aware write.
  for (const file of await readdir(operationsRoot)) {
    if (!file.endsWith(".json")) continue;
    const id = file.slice(0, -5);
    const timestamp = operationPattern.exec(id)?.[1];
    if (
      !timestamp ||
      timestamp < cutoff ||
      id === checkpoint.operationId ||
      id === interruptedOperationId
    )
      continue;
    const operation = await readFile(join(operationsRoot, file), "utf8").then(
      JSON.parse,
      (error) => {
        if (error.code === "ENOENT") return null; // Log retention can run concurrently.
        throw error;
      },
    );
    if (
      operation?.id === id &&
      operation.status === "succeeded" &&
      ["apply", "rollback"].includes(operation.type)
    )
      return true;
  }
  return false;
}

export async function restoreLegacyImageUpdatePolicy(
  state,
  operationsRoot,
  interruptedOperationId,
) {
  const { desired, normalUpdatePolicyCheckpoint: checkpoint } = state;
  if (!normalUpdateModes.includes(desired?.normalAutoUpdateMode)) return state;
  if (!checkpoint) {
    const next = { ...state };
    recordImageUpdatePolicyCheckpoint(next);
    return next;
  }
  if ((state.lastOperationId ?? null) === checkpoint.operationId) return state;

  // A changed legacy choice is durable even after the operation record ages out.
  // A successful Apply or Rollback can also write the very same selector and flag.
  const choiceChanged =
    desired.autoUpdate !== checkpoint.autoUpdate ||
    desired.selector?.mode !== checkpoint.selector?.mode ||
    desired.selector?.value !== checkpoint.selector?.value;
  const chosenByLegacyManager =
    choiceChanged ||
    (await legacySelectionSucceeded(
      operationsRoot,
      checkpoint,
      interruptedOperationId,
    ));
  const next = chosenByLegacyManager
    ? {
        ...state,
        desired: {
          ...desired,
          periodSelector: undefined,
          normalAutoUpdateMode: legacyNormalUpdateMode(desired),
        },
      }
    : { ...state };
  recordImageUpdatePolicyCheckpoint(next);
  return next;
}

async function prepareImageUpdateState(stateRoot, path, recoveryReleaseId) {
  const owner = await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!owner) {
    if (recoveryReleaseId)
      throw new Error(
        "Cannot record the recovery pause without Image Manager state",
      );
    return;
  }
  if (!owner.isFile()) throw new Error("Invalid Image Manager state file");
  const stored = JSON.parse(await readFile(path, "utf8"));
  const normalized = normalizeImageSelectors(stored);
  const needsCheckpoint =
    !normalized.normalUpdatePolicyCheckpoint &&
    normalUpdateModes.includes(normalized.desired?.normalAutoUpdateMode);
  if (normalized === stored && !needsCheckpoint && !recoveryReleaseId) return;
  const journal = await lstat(join(stateRoot, "activation-journal.json")).catch(
    (error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (journal)
    throw new Error(
      "Recover the interrupted TeX activation before changing releases",
    );
  if (needsCheckpoint) recordImageUpdatePolicyCheckpoint(normalized);
  if (recoveryReleaseId) {
    normalized.securityDowngradePause = {
      releaseId: recoveryReleaseId,
      pausedAt: new Date().toISOString(),
      reason:
        "Signed-advisory protection and automatic TeX image refresh are paused while the recovery release is active.",
    };
    if (normalized.securityCatalog)
      normalized.securityCatalog.confirmedUntil = null;
    delete normalized.securityCheck;
    delete normalized.securityRetry;
  }
  await writeAtomic(
    path,
    `${JSON.stringify(normalized, null, 2)}\n`,
    owner.mode & 0o777,
    undefined,
    owner,
  );
  if (recoveryReleaseId) {
    const { releaseId, pausedAt, reason } = normalized.securityDowngradePause;
    console.log(
      `WARNING: ${reason} Recovery release ${releaseId}, recorded at ${pausedAt}. Avoid Check for the latest version, Apply, and TeX rollback while this release is active.`,
    );
  }
}

if (isMainModule(import.meta.url)) {
  const [command, rendererEnvironment, releaseId, ...extra] =
    process.argv.slice(2);
  const prepare = command === "--prepare-deployment" && releaseId === undefined;
  const recovery =
    command === "--record-recovery-pause" &&
    /^[A-Za-z0-9._-]+$/.test(releaseId ?? "");
  if ((!prepare && !recovery) || !rendererEnvironment || extra.length)
    throw new Error(
      "usage: image-update-policy.mjs --prepare-deployment RENDERER_ENV or --record-recovery-pause RENDERER_ENV RELEASE_ID",
    );
  const environment = parseEnv(await readFile(rendererEnvironment, "utf8"));
  const stateRoot =
    environment.IMAGE_MANAGER_STATE_ROOT ??
    "/var/lib/latex-renderer-image-manager";
  await prepareImageUpdateState(
    stateRoot,
    environment.IMAGE_MANAGER_STATE_FILE ?? join(stateRoot, "state.json"),
    releaseId,
  );
}
