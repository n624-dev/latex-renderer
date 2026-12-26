// Start limits for the Linux PSI "full avg10" percentages. Setup, the Worker
// and the Admin API share this parser, so every path accepts the same values.
export const PSI_LIMIT_KEYS = Object.freeze({
  memory: "RENDERER_MEMORY_PSI_LIMIT_PERCENT",
  io: "RENDERER_IO_PSI_LIMIT_PERCENT",
});
export const PSI_LIMIT_DEFAULTS = Object.freeze({ memory: 10, io: 50 });

/** A percentage above 0 and up to 100 with at most two decimals, or "off".
 * Returns undefined for any other value. */
export function parsePsiLimit(value) {
  if (value === "off") return value;
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  if (!/^(?:0|[1-9]\d{0,2})(?:\.\d{1,2})?$/.test(String(value)))
    return undefined;
  const percent = Number(value);
  return percent > 0 && percent <= 100 ? percent : undefined;
}

export function psiLimitEnvironment(environment, resource) {
  const raw = environment[PSI_LIMIT_KEYS[resource]];
  if (raw === undefined) return PSI_LIMIT_DEFAULTS[resource];
  const limit = parsePsiLimit(raw);
  if (limit === undefined)
    throw new Error(
      `${PSI_LIMIT_KEYS[resource]} must be a percentage above 0 and up to 100, or off`,
    );
  return limit;
}
