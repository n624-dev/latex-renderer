import { downloadPublishedRelease } from "./published-release.mjs";
import { activateStandaloneHttps } from "./standalone-https.mjs";
import { reportBaselineTransportFailure } from "./baseline-transport-diagnostics.mjs";
import {
  compareReleaseVersions,
  validStableVersion,
} from "../scripts/release-version.mjs";

export function updateBaselineTag(variant, architecture, predecessorTag) {
  // Numeric pieces keep release promotion from rewriting historical identities.
  const tags = {
    legacy: `v${[1, 3, 4].join(".")}-rc.5`,
    installed: `v${[1, 3, 5].join(".")}-rc.1`,
    "native-arm64": `v${[1, 5, 0].join(".")}-rc.1`,
    "previous-stable": `v${[1, 5, 7].join(".")}`,
    "compact-origin": `v${[1, 5, 8].join(".")}`,
    predecessor: `v${[1, 7, 2].join(".")}`,
  };
  if (!Object.hasOwn(tags, variant))
    throw new Error("Unknown CI update baseline");
  if ((variant === "native-arm64" ? "arm64" : "x64") !== architecture)
    throw new Error(
      "Update baseline does not match the native host architecture",
    );
  if (variant !== "predecessor" || !predecessorTag) return tags[variant];
  if (!predecessorTag.startsWith("v") || /\s/.test(predecessorTag))
    throw new Error("Predecessor must be a stable release tag (vX.Y.Z)");
  return `v${validStableVersion(predecessorTag.slice(1))}`;
}

export function usesInstalledBaselineUpdater(variant) {
  return ["previous-stable", "compact-origin", "predecessor"].includes(variant);
}

export function updateTransitionTag(variant, baselineTag, manifest) {
  if (!usesInstalledBaselineUpdater(variant)) return null;
  const baselineVersion = baselineTag.slice(1);
  if (
    variant === "predecessor" &&
    compareReleaseVersions(baselineVersion, manifest.version) >= 0
  )
    throw new Error("Predecessor must be older than the candidate");
  if (manifest.minimumApplicationVersion === undefined) return null;
  const transition = validStableVersion(manifest.buildReceiptTransitionVersion);
  if (compareReleaseVersions(transition, manifest.version) >= 0)
    throw new Error(
      "Build receipt transition must be older than the candidate",
    );
  return compareReleaseVersions(baselineVersion, transition) < 0
    ? `v${transition}`
    : null;
}

export async function acquireUpdateBaseline(
  { variant, architecture, stage, predecessorTag, transition, apiToken, run },
  {
    download = downloadPublishedRelease,
    activateHttps = activateStandaloneHttps,
    reportFailure = reportBaselineTransportFailure,
  } = {},
) {
  const baselineTag = updateBaselineTag(variant, architecture, predecessorTag);
  if (!apiToken)
    throw new Error("CI baseline download requires its read-only API token");
  let baseline, intermediate;
  try {
    // The real downloader retains immutable identity, checksum, attestation and
    // archive checks. No local fixture DNS entry or HTTPS listener exists yet.
    baseline = await download(baselineTag, stage, { apiToken });
    if (transition)
      intermediate = await download(transition.tag, transition.stage, {
        apiToken,
      });
  } catch (error) {
    // Diagnostics must never mask the original failure or turn it into a retry.
    try {
      await reportFailure(error);
    } catch {
      /* preserve the original error */
    }
    throw error;
  }
  await activateHttps(run);
  console.log(
    JSON.stringify({
      event: "release.baseline_acquired_before_https",
      baselineTag,
      architecture,
      commit: baseline.commit,
    }),
  );
  return {
    baseline,
    baselineTag,
    ...(intermediate ? { intermediate } : {}),
  };
}
