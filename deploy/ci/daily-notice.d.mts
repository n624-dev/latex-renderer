import type { scanPublished } from "./scan-base-vulnerabilities.mjs";
type Scan = Awaited<ReturnType<typeof scanPublished>>;
export type NoticeState = {
  schema: 1;
  gaps: Record<string, number>;
  findings: string[];
  architectures?: string[][];
  coverage: string[];
  investigations: string[];
  exceptions: string[];
};
export type NoticeDecision = {
  notify: boolean;
  dueSoon: number;
  changes: Record<
    "findings" | "investigations" | "exceptions" | "coverage",
    number
  >;
};
export const dailyCoverage: string;
export function validNoticeCheckpoint(state: unknown): state is NoticeState;
export function noticeFingerprint(state: unknown): string | null;
export function noticeArchitectures(
  platforms?: Iterable<{ architecture: string }>,
): string[];
export function noticeKey(...fields: unknown[]): string;
export function decideDailyNotice(
  scan: Scan,
  options: { previous?: unknown; now: number },
): NoticeDecision & { state: NoticeState };
export function formatDailySummary(scan: Scan & { scannedAt: string }): string;
