import type { NoticeState } from "./daily-notice.mjs";
import type { scanPublished } from "./scan-base-vulnerabilities.mjs";

export function noticeCheckpoint(
  runnerTemp: string,
  report: string,
): Promise<{
  previousNotice: NoticeState | undefined;
  prepare(result: Awaited<ReturnType<typeof scanPublished>>): Promise<void>;
}>;
