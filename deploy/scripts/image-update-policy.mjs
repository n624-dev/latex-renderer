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

export function imageUpdatePolicyNeedsInitialization(state) {
  const desired = state?.desired;
  // Older Runtime preparation could write an empty state before setup committed.
  // A running installation or a saved choice takes precedence over setup.
  return (
    !state?.current &&
    !state?.previous &&
    !state?.lastOperationId &&
    desired?.normalAutoUpdateMode == null &&
    desired?.securityAutoUpdateEnabled == null &&
    !desired?.autoUpdate
  );
}

export function effectiveNormalUpdateMode(desired) {
  if (normalUpdateModes.includes(desired.normalAutoUpdateMode))
    return desired.normalAutoUpdateMode;
  if (
    desired.normalAutoUpdateMode == null &&
    desired.autoUpdate === true &&
    desired.selector?.mode === "latest"
  )
    return "daily";
  return "manual";
}
