export function downloadPublishedRelease(
  requested: string,
  stage: string,
): Promise<{ source: string; version: string; commit: string }>;
