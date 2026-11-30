import type { RendererDatabase } from "@latex-renderer/database";
import { nowIso } from "@latex-renderer/shared";
import { workerClaimsAllowed } from "./queue.js";

const promotionDelayMs = 30_000;

/** Claim the oldest eligible auxiliary item within the current resource limits. */
export function claimAuxiliaryWork(
  database: RendererDatabase,
  config: { workerId: string },
  options: { renderReady: boolean; allowPreview: boolean; allowProbe: boolean },
  timestamp = nowIso(),
) {
  if (!options.allowPreview && !options.allowProbe) return undefined;
  const oldest = database.worker.oldestAuxiliary(timestamp, options);

  const before = options.renderReady
    ? new Date(Date.parse(timestamp) - promotionDelayMs).toISOString()
    : timestamp;
  for (const { kind, since } of oldest) {
    if (since === null || since > before) continue;
    const claimed = database.transaction(() => {
      if (!workerClaimsAllowed(database) || database.previews.busy())
        return undefined;
      const owner = config.workerId;
      switch (kind) {
        case "inspection": {
          const request = database.pdfInspections.claim(owner, timestamp);
          return request ? ({ kind, request } as const) : undefined;
        }
        case "preview": {
          const request = database.previews.claim(owner, timestamp);
          return request ? ({ kind, request } as const) : undefined;
        }
        case "probe": {
          const request = database.documentProbes.claim(owner, timestamp);
          return request ? ({ kind, request } as const) : undefined;
        }
      }
    });
    if (claimed) return claimed;
  }
  return undefined;
}
