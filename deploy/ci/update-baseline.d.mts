type Baseline = { source: string; version: string; commit: string };
export function updateBaselineTag(
  variant: string,
  architecture: string,
  predecessorTag?: string,
): string;
export function usesInstalledBaselineUpdater(variant: string): boolean;
export function updateTransitionTag(
  variant: string,
  baselineTag: string,
  manifest: {
    schemaVersion: number;
    version: string;
    rollbackCompatible: boolean;
    minimumSourceVersion?: string;
    minimumApplicationVersion?: string;
    buildReceiptTransitionVersion?: string;
  },
  policy: {
    schemaVersion: number;
    rollbackCompatible: boolean;
    minimumSourceVersion: string;
    minimumApplicationVersion?: string;
    buildReceiptTransitionVersion?: string;
  },
): string | null;
export function acquireUpdateBaseline(
  options: {
    variant: string;
    architecture: string;
    stage: string;
    predecessorTag?: string;
    transition?: { tag: string; stage: string };
    apiToken: string | undefined;
    run: (command: string, args: string[]) => unknown;
  },
  dependencies?: {
    download?: (
      tag: string,
      stage: string,
      options: { apiToken: string },
    ) => Promise<Baseline>;
    activateHttps?: (
      run: (command: string, args: string[]) => unknown,
    ) => Promise<void>;
    reportFailure?: (error: unknown) => Promise<void>;
  },
): Promise<{
  baseline: Baseline;
  baselineTag: string;
  intermediate?: Baseline;
}>;
