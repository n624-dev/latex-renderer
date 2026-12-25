// Read-only state of an installed host for `server config status`. Every part
// that cannot be read becomes null, so a broken host still gets a status.
// Nothing here starts a service or opens a credential file.
import { lstat } from "node:fs/promises";
import {
  reviewServerSetupReadiness,
  setupSettingsView,
} from "../../packages/server-setup-core/src/index.mjs";
import {
  httpServiceStatus,
  httpSocketUnit,
  httpUnitProperties,
} from "./http-services.mjs";
import {
  installationSetupUnits,
  setupManagerUnits,
} from "./server-setup-units.mjs";
import {
  setupExternalSteps,
  setupReviewWarnings,
} from "./setup-resource-review.mjs";

const lanRenewService = "latex-renderer-lan-renew.service";

async function attempt(read) {
  try {
    return await read();
  } catch {
    return null;
  }
}

function unitState(unit, run) {
  if (httpSocketUnit(unit)) {
    const { service, state } = httpServiceStatus(unit, { run });
    return { service, state };
  }
  const { LoadState, ActiveState } = httpUnitProperties(unit, run);
  // Its timer starts it for each check, so it is normally inactive.
  if (
    unit === lanRenewService &&
    LoadState === "loaded" &&
    ActiveState === "inactive"
  )
    return { service: unit, state: "idle" };
  return {
    service: unit,
    state:
      LoadState !== "loaded" || !["active", "activating"].includes(ActiveState)
        ? "unavailable"
        : ActiveState === "active"
          ? "running"
          : "starting",
  };
}

async function credentialState({ id, path }, stat) {
  try {
    const info = await stat(path);
    return { id, ready: info.isFile() && info.size > 0 };
  } catch (error) {
    return { id, ready: error.code === "ENOENT" ? false : null };
  }
}

export async function readSetupDiagnostics({
  readHost,
  ownerReady,
  run,
  stat = lstat,
  readResources,
}) {
  const host = await attempt(readHost);
  if (!host) return null;
  const { current, overrides, configuredEnvironment } = host;
  const units = await attempt(() => [
    ...installationSetupUnits("existing", current),
    ...setupManagerUnits,
    ...(current.deployment.ingress?.tlsProvider === "automatic"
      ? [
          "latex-renderer-lan-https.service",
          "latex-renderer-lan-renew.timer",
          lanRenewService,
        ]
      : []),
  ]);
  return {
    // "idle" is the normal state of a service that starts on demand.
    services:
      units &&
      (await Promise.all(
        units.map(
          async (service) =>
            (await attempt(() => unitState(service, run))) ?? {
              service,
              state: "unknown",
            },
        ),
      )),
    ownerReady: await attempt(() => ownerReady(current)),
    credentials: await attempt(() =>
      Promise.all(
        reviewServerSetupReadiness(current, {
          previous: current,
        }).requiredCredentialFiles.map((file) => credentialState(file, stat)),
      ),
    ),
    warnings: await attempt(() =>
      setupReviewWarnings(
        setupSettingsView(current, overrides, configuredEnvironment).filter(
          ({ host: value, hostConfigured, override }) =>
            hostConfigured && override !== null && override !== value,
        ),
        current,
        overrides,
        readResources,
      ),
    ),
    cloudflareExternalSteps: setupExternalSteps(current),
  };
}
