/** Each service assigns its own request ID; compare the rest of an error body. */
export function withoutRequestId(value: unknown): unknown {
  if (typeof value !== "object" || value === null || !("error" in value))
    return value;
  const { error } = value;
  if (typeof error !== "object" || error === null) return value;
  const rest: Record<string, unknown> = { ...error };
  delete rest.requestId;
  return { ...value, error: rest };
}
