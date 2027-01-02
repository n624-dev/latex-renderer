export const start = Date.parse("2026-01-01T00:00:00.000Z");
export const day = 86400000;
export const policy = {
  enabled: true,
  normal: true,
  security: false,
  pin: null,
};
export const validity = {
  observedAt: start,
  expiresAt: start + 8 * day,
  revoked: false,
};
export const slotId = "c".repeat(64);
export const updater = {
  status: "ready",
  running: { slotId, version: "1.0.0", commit: "a".repeat(40) },
  selectedSlotId: slotId,
  candidateSlotId: null,
  pending: false,
  bootstrap: false,
};
export const tick = {
  id: "1".repeat(32),
  result: "success",
  at: new Date(start).toISOString(),
};
export const idle = {
  version: 1,
  activeOperationId: null,
  lastOperationId: null,
  lastOperationOutcome: null,
  lastError: null,
  persistenceError: null,
  updater,
  refreshEvents: [tick],
};
export const operationId = "updop_font_" + tick.id;

export const retry = {
  type: "automatic-apply",
  requestedBytes: 4096,
  maxUserStorageBytes: 2 ** 30,
  minFreeStorageBytes: 0,
} as const;
