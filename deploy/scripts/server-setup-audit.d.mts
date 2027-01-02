import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
import type { runServerSetupChild } from "./server-setup-child.mjs";

export interface SetupAuditEntry {
  action: "server.settings.applied" | "server.settings.recovered";
  result: "success" | "failure";
  metadata: Record<string, unknown>;
}
export interface SetupAuditChange {
  scope: "existing" | "ingress";
  candidate: ServerSetupReview;
  reviewed: {
    current: ServerSetupReview;
    overrides?: Record<string, number | null>;
    credentialChanges?: string[];
    unchanged: boolean;
  };
  reason?: string;
}
export type SetupAuditResult = "recorded" | "failed";
export function setupChangeAudit(
  change: SetupAuditChange,
  error?: unknown,
): SetupAuditEntry;
export function ingressPolicyAudit(
  action: "adopt" | "disable" | "enable",
  before: string,
  after: string,
  result: SetupAuditEntry["result"],
): SetupAuditEntry;
export function setupRecoveryAudit(
  scope: string,
  committed: boolean,
): SetupAuditEntry;
export function writeSetupAudit(
  databasePath: string,
  entry: SetupAuditEntry,
): void;
export function recordSetupAudit(
  entry: SetupAuditEntry,
  run?: typeof runServerSetupChild,
): Promise<SetupAuditResult>;
export function auditSetupChange<T extends object>(
  change: SetupAuditChange,
  operation: () => Promise<T>,
  record?: (entry: SetupAuditEntry) => Promise<SetupAuditResult>,
): Promise<T & { audit?: SetupAuditResult }>;
export function auditSetupRecovery<
  T extends { recovered: boolean; committed?: boolean },
>(
  scope: string,
  operation: () => Promise<T>,
  options?: {
    committed?: boolean;
    record?: (entry: SetupAuditEntry) => Promise<SetupAuditResult>;
  },
): Promise<T & { audit?: SetupAuditResult }>;
