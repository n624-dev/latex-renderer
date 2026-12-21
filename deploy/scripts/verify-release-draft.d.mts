export function draftAssetNames(version: string): string[];
export function verifyReleaseDraft(
  tag: string,
  options?: {
    gh?: (args: string[], work: string) => string;
    report?: (line: string) => void;
    readManifest?: (artifact: string, version: string) => unknown;
  },
): Promise<boolean>;
