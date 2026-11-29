export class ApiKeyReceiptUncertainError extends Error {}

/** Read a one-time credential without exposing a failed or partial response. */
export async function readApiKeyReceipt(
  pending: Promise<Response>,
  read: (response: Response) => Promise<unknown>,
  guidance: string,
): Promise<unknown> {
  const uncertain = () => new ApiKeyReceiptUncertainError(guidance);
  const response = await pending.catch(() => {
    throw uncertain();
  });
  // A direct client rejection is handled by the existing Admin API reader.
  if (
    !response.redirected &&
    response.status >= 400 &&
    response.status < 500 &&
    response.status !== 408
  )
    return read(response);

  if (!response.ok || response.redirected) throw uncertain();
  const value = await read(response).catch(() => {
    throw uncertain();
  });
  if (
    typeof value !== "object" ||
    value === null ||
    !("apiKey" in value) ||
    typeof value.apiKey !== "string" ||
    value.apiKey.trim().length === 0
  )
    throw uncertain();
  return value;
}
