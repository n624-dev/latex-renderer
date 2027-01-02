import type { FontUpdateView } from "@latex-renderer/contracts/font-supply";

export const initialFontPolicy = {
  enabled: false,
  providers: ["google-fonts"],
  allowUsers: false,
  revision: 0,
  fontsourcePaused: false,
};

export function fontUpdateFixture(revision = 18): FontUpdateView {
  return {
    sources: "unconfigured",
    fontsourcePaused: true,
    effective: {
      acquisition: "disabled",
      normalUpdates: "disabled",
      securityUpdates: "disabled",
      automaticRepair: "disabled",
      activation: "disabled",
    },
    readiness: "unknown",
    updateAvailability: "unknown",
    capacity: { usedBytes: 2048, limitBytes: 8192, remainingBytes: 6144 },
    truncated: true,
    targets: [
      {
        id: 42,
        provider: "debian-main",
        revision,
        configured: {
          enabled: true,
          normalUpdates: false,
          securityUpdates: true,
          pinned: true,
        },
        activeRevision: 4,
        lastGoodRevision: 2,
        historyTruncated: true,
        history: [
          {
            type: "automatic-apply",
            status: "failed",
            role: null,
            startedAt: "2026-12-28T13:00:00.000Z",
            finishedAt: "2026-12-28T13:01:00.000Z",
            failure: "validation",
          },
          {
            type: "apply",
            status: "succeeded",
            role: "retained",
            startedAt: "2026-12-27T10:00:00.000Z",
            finishedAt: "2026-12-27T10:02:00.000Z",
            failure: null,
          },
        ],
      },
    ],
  };
}
