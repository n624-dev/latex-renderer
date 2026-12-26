export const baseInputFiles: string[];
export function baseBuildInputs(
  read?: (path: string) => Promise<string | Uint8Array>,
): Promise<{ inputs: string; debianImage: string; debianSnapshot: string }>;
