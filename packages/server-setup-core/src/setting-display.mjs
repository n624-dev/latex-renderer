import { retentionWord } from "./retention-options.mjs";
import { outputModeLabel } from "./output-status-view.mjs";

const choices = {
  cloudflare: "Cloudflare",
  "cloudflare-access": "Cloudflare Access",
  oidc: "OIDC",
  both: "passwordAndOidc",
  native: "builtInLogin",
  local: "thisComputerOnly",
  lan: "localNetwork",
  internet: "internet",
  custom: "supplyYourOwnCertificate",
  automatic: "automaticLanHttps",
  "akebi-keyless": "akebiKeylessSigning",
  "akebi-local-acme": "akebiObtainALocalCertificateAutomatically",
};
export function settingOptionLabel(name, value, t) {
  return (
    retentionWord(name, value, t) ??
    t(
      name === "runtime.outputMode"
        ? outputModeLabel(value)
        : (choices[value] ?? value),
    )
  );
}

export function showProxyContext(diff, fields, initialOrIngress) {
  return (
    !diff.some(({ name }) => name === "operator.trustLoopbackProxy") &&
    (initialOrIngress ||
      diff.some(({ name }) => fields.get(name)?.category === "network"))
  );
}

export function settingValue(item, value, t, language, formatBytes) {
  if (value == null) return t("notSet");
  const word = retentionWord(item?.name, value, t);
  if (word) return word;
  if (item?.type === "percent" && value === "off") return t("disabled");
  if (typeof value === "string")
    return item?.name === "rendererImage" && value === "managed"
      ? t("managed")
      : item?.values?.includes(value)
        ? settingOptionLabel(item.name, value, t)
        : value;
  if (typeof value === "boolean") return t(value ? "enabled" : "disabled");
  if (typeof value === "number") {
    const amount = value / (item?.scale ?? 1);
    const unit = item?.unit;
    if (!unit || unit === "count") return String(amount);
    if (unit === "bytes") return formatBytes(value);
    if (["milliseconds", "seconds", "minutes", "hours", "days"].includes(unit))
      return new Intl.NumberFormat(language, {
        style: "unit",
        unit: unit.slice(0, -1),
        unitDisplay: "short",
        useGrouping: false,
      }).format(amount);
    return `${amount} ${unit}`;
  }
  return value.join(", ");
}
