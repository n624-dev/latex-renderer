import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { URL } from "node:url";
import { downloadPublishedRelease } from "./published-release.mjs";
import { activateStandaloneHttps } from "./standalone-https.mjs";
import { reportBaselineTransportFailure } from "./baseline-transport-diagnostics.mjs";
import { managedRelease } from "../scripts/release-build-policy.mjs";
import {
  compareReleaseVersions,
  validReleaseVersion,
  validStableVersion,
} from "../scripts/release-version.mjs";

const receiptCutover = [1, 7, 3].join(".");

function currentStableTag() {
  // Only Stable promotion has already advanced the checkout's pointer.
  const pointer = new URL(
    "../../docs/self-hosting-release.json",
    import.meta.url,
  );
  let version;
  try {
    version = validStableVersion(
      process.env.CI_PROMOTION_STABLE ||
        JSON.parse(readFileSync(pointer, "utf8")).version,
    );
  } catch (cause) {
    throw new Error(
      "current-stable requires a published Stable predecessor in docs/self-hosting-release.json",
      { cause },
    );
  }
  if (!managedRelease(version))
    throw new Error(
      `current-stable requires a managed Stable predecessor, found v${version}`,
    );
  return `v${version}`;
}

// Hosts take the installed transition from any release between these two.
export function transitionBaselineTag(
  name = process.env.TRANSITION_BASELINE ?? "earliest",
) {
  const tags = {
    earliest: `v${[1, 7, 4].join(".")}`,
    latest: `v${[1, 7, 8].join(".")}`,
  };
  if (!Object.hasOwn(tags, name))
    throw new Error("Unknown transition baseline");
  return tags[name];
}

export function updateBaselineTag(variant, architecture, predecessorTag) {
  // Numeric pieces keep release promotion from rewriting historical identities.
  const tags = {
    legacy: `v${[1, 3, 3].join(".")}`,
    installed: `v${[1, 3, 5].join(".")}-rc.1`,
    "native-arm64": `v${[1, 5, 0].join(".")}-rc.1`,
    "previous-stable": `v${[1, 5, 7].join(".")}`,
    get "current-stable"() {
      return currentStableTag();
    },
    get "stable-host"() {
      const tag = currentStableTag();
      if (process.env.CI_PROMOTION_STABLE || tag !== "v" + [1, 12, 2].join("."))
        throw new Error("Unexpected published Stable for the disposable host");
      return tag;
    },
    "compact-origin": `v${[1, 5, 8].join(".")}`,
    predecessor: `v${[1, 7, 2].join(".")}`,
    "managed-predecessor": `v${[1, 7, 2].join(".")}`,
    transition: transitionBaselineTag(),
    "policy-predecessor": `v${[1, 7, 4].join(".")}`,
    "configured-predecessor": predecessorTag,
  };
  if (!Object.hasOwn(tags, variant))
    throw new Error("Unknown CI update baseline");
  if (
    variant === "transition" || variant === "stable-host"
      ? !["x64", "arm64"].includes(architecture)
      : (variant === "native-arm64" ? "arm64" : "x64") !== architecture
  )
    throw new Error(
      "Update baseline does not match the native host architecture",
    );
  if (variant !== "configured-predecessor") return tags[variant];
  if (!predecessorTag?.startsWith("v") || /\s/.test(predecessorTag))
    throw new Error(
      "Configured predecessor must be a stable release tag (vX.Y.Z)",
    );
  const version = validStableVersion(predecessorTag.slice(1));
  // These hosts keep legacy units bound to a private tool generation. The
  // driver can refresh that generation only on the first managed update.
  if (managedRelease(version))
    throw new Error(
      "A configured predecessor with a managed archive is not supported yet",
    );
  return `v${version}`;
}

// A first installation of v1.7.2 cannot use its update deployment path: its
// deploy script waits for API services that it starts only later. Hosts reach
// v1.7.2 by setup or by an update, so predecessor hosts start from an earlier
// stable release and apply the predecessor through its installed controller.
export function predecessorSeedTag(variant) {
  if (variant === "current-stable" || variant === "stable-host")
    return transitionBaselineTag("earliest");
  // The published policy predecessor supports direct initial deployment.
  if (variant === "policy-predecessor") return null;
  // The later host is an earlier one whose automatic policy applied Latest.
  if (variant === "transition")
    return transitionBaselineTag() === transitionBaselineTag("earliest")
      ? null
      : transitionBaselineTag("earliest");
  return isPredecessorBaseline(variant) ? `v${[1, 5, 7].join(".")}` : null;
}

export function isPredecessorBaseline(variant) {
  return [
    "current-stable",
    "stable-host",
    "transition",
    "predecessor",
    "managed-predecessor",
    "policy-predecessor",
    "configured-predecessor",
  ].includes(variant);
}

export function usesInstalledBaselineUpdater(variant) {
  return (
    isPredecessorBaseline(variant) ||
    ["previous-stable", "compact-origin"].includes(variant)
  );
}

export async function readUpdateBuildPolicy(source) {
  const manifest = JSON.parse(
    await readFile(join(source, ".latex-renderer-release.json"), "utf8"),
  );
  const policyPath = "deploy/release-policy.json";
  try {
    return [
      manifest,
      JSON.parse(await readFile(join(source, policyPath), "utf8")),
    ];
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (
      compareReleaseVersions(
        manifest.version.split("-rc.")[0],
        receiptCutover,
      ) >= 0
    )
      throw new Error(
        `Signed release v${manifest.version} lacks the transition build policy: missing ${policyPath}`,
        { cause: error },
      );
    throw new Error(
      `Signed release v${manifest.version} is missing ${policyPath}`,
      { cause: error },
    );
  }
}

export function updateTransitionTag(variant, baselineTag, manifest, policy) {
  const version = validReleaseVersion(manifest.version);
  const baselineVersion = baselineTag.slice(1);
  if (
    isPredecessorBaseline(variant) &&
    compareReleaseVersions(baselineVersion, version) >= 0
  )
    throw new Error(
      `Predecessor must be older than the candidate (${variant}: ${baselineTag} -> v${version})`,
    );

  const transition = policy?.buildReceiptTransitionVersion;
  const order = compareReleaseVersions(
    version.split("-rc.")[0],
    receiptCutover,
  );
  if (
    order >= 0 &&
    (transition === undefined ||
      manifest.buildReceiptTransitionVersion === undefined)
  )
    throw new Error(
      `Signed release v${version} lacks the transition build policy. Both the signed manifest and deploy/release-policy.json must declare buildReceiptTransitionVersion=${receiptCutover}.`,
    );
  if (
    manifest.schemaVersion !== 1 ||
    policy?.schemaVersion !== 1 ||
    typeof policy.rollbackCompatible !== "boolean" ||
    manifest.rollbackCompatible !== policy.rollbackCompatible ||
    manifest.buildReceiptTransitionVersion !== transition ||
    (transition !== undefined &&
      (transition !== receiptCutover || order < 0)) ||
    policy.minimumApplicationVersion !== undefined
  )
    throw new Error(
      `Release v${version} has inconsistent build policy. For the v${receiptCutover} build receipt transition and later releases, both the signed manifest and deploy/release-policy.json must declare buildReceiptTransitionVersion=${receiptCutover} and agree on the policy fields.`,
    );

  const receiptRequired = order > 0;
  const [floor, otherFloor] = receiptRequired
    ? [manifest.minimumApplicationVersion, manifest.minimumSourceVersion]
    : [manifest.minimumSourceVersion, manifest.minimumApplicationVersion];
  if (
    floor === undefined ||
    otherFloor !== undefined ||
    validStableVersion(floor) !==
      validStableVersion(policy.minimumSourceVersion) ||
    compareReleaseVersions(floor, version) >= 0
  )
    throw new Error(
      "Release update floor does not match its build format and signed policy. " +
        `The v${version} manifest must declare only ${receiptRequired ? "minimumApplicationVersion" : "minimumSourceVersion"}, ` +
        "matching deploy/release-policy.json minimumSourceVersion and older than the candidate.",
    );

  return receiptRequired &&
    (variant === "legacy" || usesInstalledBaselineUpdater(variant)) &&
    compareReleaseVersions(baselineVersion, transition) < 0
    ? `v${transition}`
    : null;
}

export async function acquireUpdateBaseline(
  { variant, architecture, stage, predecessorTag, transition, seed, run },
  {
    download = downloadPublishedRelease,
    activateHttps = activateStandaloneHttps,
    reportFailure = reportBaselineTransportFailure,
  } = {},
) {
  const baselineTag = updateBaselineTag(variant, architecture, predecessorTag);
  let baseline, intermediate, seedRelease;
  try {
    // The real downloader retains immutable identity, checksum, attestation and
    // archive checks. The standalone application proxy is still stopped.
    baseline = await download(baselineTag, stage);
    if (transition)
      intermediate = await download(transition.tag, transition.stage);
    if (seed) seedRelease = await download(seed.tag, seed.stage);
  } catch (error) {
    if (variant === "current-stable" && !baseline)
      console.error(
        `current-stable could not verify published Stable predecessor ${baselineTag}`,
      );
    // Diagnostics must never mask the original failure or turn it into a retry.
    try {
      await reportFailure(error);
    } catch {
      /* preserve the original error */
    }
    throw error;
  }
  await activateHttps(run, baseline);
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
    ...(seedRelease ? { seed: seedRelease } : {}),
  };
}
