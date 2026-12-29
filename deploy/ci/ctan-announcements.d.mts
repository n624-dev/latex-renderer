export function collectCtanAnnouncements(): Promise<{
  source: "ctan";
  checkedAt: string;
  coverage: "incomplete";
  status: "ok" | "stale" | "invalid" | "unavailable";
  leads: { id: string; updated: string; reference: string }[];
}>;
export type CtanCollector = () => Promise<unknown>;
export type CtanReview = Omit<
  Awaited<ReturnType<typeof collectCtanAnnouncements>>,
  "source" | "checkedAt"
>;
export function reviewCtanAnnouncements(
  collect?: CtanCollector,
): Promise<CtanReview>;
