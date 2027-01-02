// New downloads only. Stored sources, signed evidence and history also
// recognise providers that are not offered by this release.
export const selectableFontProviders: ReadonlySet<string> = new Set([
  "google-fonts",
  "github-releases",
  "fontsource",
]);

// Font bytes, the declaration or pack manifest, and its terminating LF.
export const maxFontHeaderBytes = 400 * 1024;
export const maxFontUploadBytes = 32 * 1024 ** 2 + maxFontHeaderBytes + 1;
export const fontUploadTimeoutMs = 120_000;

export function isFontUpload(method: string, path: string): boolean {
  return (
    method === "POST" &&
    /^\/(?:api|internal)\/v1\/fonts(?:\/import)?$/.test(path)
  );
}
