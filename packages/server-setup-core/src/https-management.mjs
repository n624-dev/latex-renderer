// The same closed combinations are used by the host, Admin and both readers.
// No qualification result currently permits automatic application.
export const unavailableHttps = Object.freeze({
  policy: "unavailable",
  eligibility: "unavailable",
  recovery: "unavailable",
});

export function isHttpsManagement(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 3 ||
    !["policy", "eligibility", "recovery"].every((key) =>
      Object.hasOwn(value, key),
    )
  )
    return false;
  const { policy, eligibility, recovery } = value;
  if (policy === "unavailable")
    return (
      eligibility === "unavailable" &&
      ["unavailable", "setup-pending", "reload-pending"].includes(recovery)
    );
  if (recovery !== "none") return false;
  switch (policy) {
    case "managed":
      return [
        "host-unproven",
        "runtime-unconfirmed",
        "unsupported-sandbox",
      ].includes(eligibility);
    case "disabled":
      return eligibility === "disabled";
    case "confirmation-required":
      return eligibility === "management-unconfirmed";
    case "unmanaged":
      return eligibility === "configuration-changed";
    default:
      return false;
  }
}

// Re-encode only the fixed fields. Byte equality rejects duplicate keys,
// extensions and older encodings even when they parse to a valid status.
export function encodeHttpsStatus(nonce, generation, checkedAt, status) {
  if (
    !Number.isSafeInteger(checkedAt) ||
    typeof nonce !== "string" ||
    !/^[a-f0-9]{32}$/.test(nonce) ||
    typeof generation !== "string" ||
    !/^[a-f0-9]{64}$/.test(generation) ||
    !isHttpsManagement(status) ||
    status.recovery === "unavailable"
  )
    return null;
  const { policy, eligibility, recovery } = status;
  return JSON.stringify({
    version: 1,
    nonce,
    generation,
    checkedAt,
    status: { policy, eligibility, recovery },
  });
}

// Admin Web and the terminal share the same catalog keys.
export const httpsEnglish = {
  httpsInspect: "Check policy on the server",
  httpsInterrupted: "Check after setup stops unexpectedly",
  httpsConflict:
    "If a reload is pending or records conflict, stop and keep the records for local review.",
  httpsOperator: "Keep managing your own proxy separately.",
  httpsUnavailable:
    "Admin cannot verify the automatic update policy, eligibility or whether recovery is needed.",
  httpsManaged: "Setup manages HTTPS. Automatic updates are blocked.",
  httpsHost: "This host has not been approved for updates.",
  httpsRuntime: "The runtime is unconfirmed.",
  httpsSandbox: "The service sandbox is unsupported.",
  httpsConfirm: "Automatic updates need one confirmation in setup.",
  httpsDisabled: "Automatic updates are off.",
  httpsChanged: "The configuration has changed. Automatic updates are blocked.",
  httpsClear: "There is no pending setup or reload record.",
  httpsSetupPending: "Check the pending setup on the server.",
  httpsReloadPending: "A reload is pending. Keep the records for local review.",
};

export function httpsStatusMessages({ eligibility, recovery }) {
  if (recovery === "setup-pending") return ["httpsSetupPending"];
  if (recovery === "reload-pending") return ["httpsReloadPending"];
  const reason = {
    "host-unproven": ["httpsManaged", "httpsHost"],
    "runtime-unconfirmed": ["httpsManaged", "httpsRuntime"],
    "unsupported-sandbox": ["httpsManaged", "httpsSandbox"],
    "management-unconfirmed": ["httpsConfirm"],
    disabled: ["httpsDisabled"],
    "configuration-changed": ["httpsChanged"],
  };
  return eligibility === "unavailable"
    ? ["httpsUnavailable"]
    : [...reason[eligibility], "httpsClear"];
}
