export function downloadPublishedRelease(
  requested: string,
  stage: string,
  options?: { quiet?: boolean },
): Promise<{ source: string; version: string; commit: string }>;
