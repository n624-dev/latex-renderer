import type { RendererDatabase } from "@latex-renderer/database";

/** Stores the administrator setting and a Worker measurement of a shortage. */
export function measuredShortage(
  database: Pick<RendererDatabase, "settings">,
  {
    limitMinutes = 30,
    lastedMinutes = 31,
  }: { limitMinutes?: number; lastedMinutes?: number } = {},
) {
  const now = Date.now(),
    at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  database.settings.upsert(
    "resource_shortage_limit_minutes",
    limitMinutes,
    "admin",
    at(0),
  );
  database.settings.upsert(
    "worker_admission",
    {
      state: "memory_low",
      reasons: ["memory_low"],
      checkedAt: at(0),
      shortageSince: at(lastedMinutes),
    },
    "system",
    at(0),
  );
}
