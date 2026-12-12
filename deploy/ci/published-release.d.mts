export function downloadPublishedRelease(
  requested: string,
  stage: string,
  options?: {
    apiToken?: string | undefined;
    // Test seam for the bounded retry delay.
    sleep?:
      | ((
          milliseconds: number,
          options: { signal: AbortSignal | undefined },
        ) => Promise<unknown>)
      | undefined;
  },
): Promise<{ source: string; version: string; commit: string }>;
