// Font bytes, the declaration or pack manifest, and its terminating LF.
export const maxFontUploadBytes = 32 * 1024 ** 2 + 400 * 1024 + 1;
export const fontUploadTimeoutMs = 120_000;

export function isFontUpload(method: string, path: string): boolean {
  return (
    method === "POST" &&
    /^\/(?:api|internal)\/v1\/fonts(?:\/import)?$/.test(path)
  );
}
