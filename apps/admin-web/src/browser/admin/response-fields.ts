export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export const isString = (value: unknown) => typeof value === "string";
export const isBoolean = (value: unknown) => typeof value === "boolean";
export const optional = (value: unknown, check: (value: unknown) => boolean) =>
  value === undefined || check(value);
export const nullable = (value: unknown, check: (value: unknown) => boolean) =>
  value === undefined || value === null || check(value);

export const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
export const arrayOf =
  (check: (value: unknown) => boolean) => (value: unknown) =>
    Array.isArray(value) && value.every(check);
export const strings = arrayOf(isString);

export function readResponseField<T>(
  value: unknown,
  check: (input: unknown) => input is T,
  invalid: string,
): T {
  if (!check(value)) throw new Error(invalid);
  return value;
}

export const isRetention = (v: unknown) =>
  record(v) &&
  isString(v.state) &&
  isString(v.origin) &&
  (v.deadline === null || isString(v.deadline)) &&
  strings(v.reasons);
