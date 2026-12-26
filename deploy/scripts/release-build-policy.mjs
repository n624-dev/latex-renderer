import {
  compareReleaseVersions,
  validReleaseVersion,
  validStableVersion,
} from "./release-version.mjs";

// v1.7.8 is the last published release using the original archive name.
export function managedRelease(version) {
  return compareReleaseVersions(version, "1.7.8") > 0;
}

export function serverDirectory(version) {
  return `latex-renderer-server-${validReleaseVersion(version)}`;
}

export function serverArchive(version) {
  return `${serverDirectory(version)}${managedRelease(version) ? "-managed" : ""}.tar.gz`;
}

// All consumers require exactly one server archive, even on a reused draft.
export function serverAsset(assets, expected) {
  if (!Array.isArray(assets)) return null;
  const archives = assets.filter((item) =>
    /^latex-renderer-server-.*\.tar\.gz$/.test(item?.name),
  );
  return archives.length === 1 && archives[0].name === expected
    ? archives[0]
    : null;
}

function releaseCore(version) {
  return validReleaseVersion(version).split("-rc.")[0];
}

export function releaseBuildFields(policy, version) {
  if (
    policy.schemaVersion !== 1 ||
    typeof policy.rollbackCompatible !== "boolean" ||
    policy.minimumApplicationVersion !== undefined
  )
    throw new Error("Invalid bundled release build policy");
  const transition = validStableVersion(policy.buildReceiptTransitionVersion);
  const floor = validStableVersion(policy.minimumSourceVersion);
  const order = compareReleaseVersions(releaseCore(version), transition);
  if (order < 0)
    throw new Error(`Release build policy starts at v${transition}`);
  if (compareReleaseVersions(floor, version) >= 0)
    throw new Error("Release update floor must be older than the release");
  return {
    buildReceiptTransitionVersion: transition,
    ...(order === 0
      ? { minimumSourceVersion: floor }
      : { minimumApplicationVersion: floor }),
  };
}

export function releaseBuildPolicy(manifest) {
  const {
    version,
    buildReceiptTransitionVersion,
    minimumSourceVersion,
    minimumApplicationVersion,
  } = manifest;
  if (buildReceiptTransitionVersion === undefined) {
    return {
      floor: validStableVersion(
        minimumApplicationVersion ?? minimumSourceVersion,
      ),
    };
  }
  const transition = validStableVersion(buildReceiptTransitionVersion);
  const order = compareReleaseVersions(releaseCore(version), transition);
  if (order === 0 && minimumApplicationVersion === undefined)
    return {
      floor: validStableVersion(minimumSourceVersion),
      transition: true,
    };
  if (order > 0 && minimumSourceVersion === undefined)
    return {
      floor: validStableVersion(minimumApplicationVersion),
      requiredTransition: transition,
    };
  throw new Error("Release manifest does not match its build format");
}

export function assertApplicationUpdatePath(manifest, installedVersion) {
  const { floor, requiredTransition, transition } =
    releaseBuildPolicy(manifest);
  if (!transition && manifest.minimumApplicationVersion === undefined)
    throw new Error(
      "The requested release does not declare the current build format",
    );
  if (
    requiredTransition &&
    (!installedVersion ||
      compareReleaseVersions(
        releaseCore(installedVersion),
        requiredTransition,
      ) < 0)
  )
    throw new Error(
      `Apply v${requiredTransition} first and wait for its Updater activation before applying v${manifest.version}.`,
    );
  if (installedVersion && compareReleaseVersions(installedVersion, floor) < 0)
    throw new Error(`v${manifest.version} requires at least v${floor}`);
}
