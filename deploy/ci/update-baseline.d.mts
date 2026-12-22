type Baseline = { source: string; version: string; commit: string };
export function transitionBaselineTag(name?: string): string;
export function updateBaselineTag(
  variant: string,
  architecture: string,
  predecessorTag?: string,
): string;
export function usesInstalledBaselineUpdater(variant: string): boolean;
export function isPredecessorBaseline(variant: string): boolean;
export function predecessorSeedTag(variant: string): string | null;
type ReleasePolicy = {
  schemaVersion: number;
  rollbackCompatible: boolean;
  minimumSourceVersion: string;
  minimumApplicationVersion?: string;
  buildReceiptTransitionVersion?: string;
};
type ReleaseManifest = Omit<ReleasePolicy, "minimumSourceVersion"> & {
  version: string;
  minimumSourceVersion?: string;
};
export function readUpdateBuildPolicy(
  source: string,
): Promise<[ReleaseManifest, ReleasePolicy]>;
export function updateTransitionTag(
  variant: string,
  baselineTag: string,
  manifest: ReleaseManifest,
  policy: ReleasePolicy,
): string | null;
export function acquireUpdateBaseline(
  options: {
    variant: string;
    architecture: string;
    stage: string;
    predecessorTag?: string;
    transition?: { tag: string; stage: string };
    seed?: { tag: string; stage: string };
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
      baseline: Baseline,
    ) => Promise<void>;
    reportFailure?: (error: unknown) => Promise<void>;
  },
): Promise<{
  baseline: Baseline;
  baselineTag: string;
  intermediate?: Baseline;
  seed?: Baseline;
}>;
