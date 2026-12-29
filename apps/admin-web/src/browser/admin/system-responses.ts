import type { MaintenanceMode } from "@latex-renderer/contracts";
import type { RendererOutputStatus } from "../../../../../deploy/scripts/renderer-output-settings.mjs";
import type {
  HealthComponents,
  WorkerHealth,
} from "../../../../../deploy/scripts/worker-health.mjs";
import type { AdmissionStatus } from "../../../../../deploy/scripts/host-resources.mjs";
import type { WaitingWork } from "../../../../../deploy/scripts/management-work.mjs";
import type { ShortageLimit } from "./resource-status.js";
import {
  record,
  isString,
  isBoolean,
  optional,
  nullable,
  arrayOf,
  strings,
  isNumber,
} from "./response-fields.js";
import { hasText } from "./list-responses.js";

interface SystemStatus {
  revokedTicketKids?: string[];
  jobs?: { status: string; count: number }[];
  maintenance: MaintenanceMode;
  worker: string;
  writeEnabled: boolean;
  reverseProxyWarning?: unknown;
  httpsManagement?: {
    policy: "unavailable";
    eligibility: "unavailable";
    recovery: "unavailable";
  };
  rendering?:
    | (Partial<Pick<WorkerHealth, "state" | "reason" | "operational">> & {
        output?: RendererOutputStatus;
        admission?: AdmissionStatus | null;
        shortageLimit?: ShortageLimit;
      })
    | null;
  health?: HealthComponents | null;
  httpServices?: {
    managed: boolean;
    services: { service: string; state: string }[];
  } | null;
  managementWork?: WaitingWork[];
}

type Overview = Pick<
  SystemStatus,
  | "maintenance"
  | "worker"
  | "writeEnabled"
  | "httpServices"
  | "jobs"
  | "reverseProxyWarning"
> & { rendering?: Partial<WorkerHealth> | null };
const component = (v: unknown) =>
  record(v) &&
  isString(v.state) &&
  optional(v.reason, isString) &&
  optional(v.checkedAt, isString) &&
  optional(v.reasons, strings);
const health = (v: unknown) =>
  record(v) &&
  [
    "api",
    "authentication",
    "worker",
    "docker",
    "jobIntake",
    "renderStart",
  ].every((k) => component(v[k])) &&
  nullable(v.gateway, component) &&
  record(v.metrics) &&
  isBoolean(v.metrics.enabled);

const measurement = (v: unknown) => v === null || isNumber(v);
const capacity = (v: unknown) =>
  record(v) &&
  isString(v.result) &&
  measurement(v.availableBytes) &&
  measurement(v.requiredBytes);
const pressure = (v: unknown) =>
  record(v) &&
  isString(v.result) &&
  measurement(v.percent) &&
  (v.limit === "off" || isNumber(v.limit)) &&
  nullable(v.failingSince, isString);
function admission(v: unknown) {
  return (
    record(v) &&
    strings(v.reasons) &&
    isBoolean(v.fresh) &&
    isString(v.checkedAt) &&
    measurement(v.waitSeconds) &&
    capacity(v.memory) &&
    pressure(v.memoryPsi) &&
    pressure(v.ioPsi) &&
    record(v.cgroup) &&
    hasText(v.cgroup, "status", "result") &&
    measurement(v.cgroup.limitBytes) &&
    measurement(v.cgroup.availableBytes) &&
    arrayOf((x) => record(x) && capacity(x) && strings(x.roles))(v.storage) &&
    arrayOf(
      (x) =>
        record(x) &&
        isString(x.code) &&
        (x.requiredBytes === undefined ||
          (isNumber(x.requiredBytes) && isNumber(x.totalBytes))),
    )(v.findings)
  );
}
function output(v: unknown) {
  return (
    record(v) &&
    hasText(v, "configuredMode", "backend", "protection") &&
    (v.effectiveMode === null || isString(v.effectiveMode)) &&
    isBoolean(v.byteLimitEffective) &&
    isBoolean(v.fileCountLimitEffective) &&
    [
      "filesystem",
      "warning",
      "reasonCode",
      "fallbackReason",
      "storageByteLimit",
      "storageObjectLimit",
    ].every((k) => nullable(v[k], isString)) &&
    record(v.lastVerification) &&
    isString(v.lastVerification.result) &&
    nullable(v.lastVerification.at, isString)
  );
}
export function isOverview(
  v: unknown,
): v is Overview & Record<string, unknown> {
  return (
    record(v) &&
    hasText(v, "maintenance", "worker") &&
    ["normal", "reject-new-jobs", "read-only", "lockdown"].includes(
      v.maintenance,
    ) &&
    isBoolean(v.writeEnabled) &&
    optional(
      v.jobs,
      arrayOf((x) => record(x) && isString(x.status) && isNumber(x.count)),
    ) &&
    nullable(
      v.rendering,
      (r) =>
        record(r) &&
        optional(r.state, isString) &&
        nullable(r.reason, isString) &&
        optional(r.operational, isBoolean),
    ) &&
    nullable(
      v.httpServices,
      (h) =>
        record(h) &&
        isBoolean(h.managed) &&
        arrayOf((x) => hasText(x, "service", "state"))(h.services),
    )
  );
}
export function isSystemStatus(v: unknown): v is SystemStatus {
  return (
    isOverview(v) &&
    optional(
      v.httpsManagement,
      (m) =>
        record(m) &&
        Object.keys(m).length === 3 &&
        m.policy === "unavailable" &&
        m.eligibility === "unavailable" &&
        m.recovery === "unavailable",
    ) &&
    optional(v.revokedTicketKids, strings) &&
    nullable(v.health, health) &&
    optional(
      v.managementWork,
      arrayOf(
        (w) =>
          record(w) &&
          hasText(w, "work", "since", "until") &&
          strings(w.reasons),
      ),
    ) &&
    nullable(
      v.rendering,
      (r) =>
        record(r) &&
        nullable(r.admission, admission) &&
        optional(r.output, output) &&
        optional(
          r.shortageLimit,
          (x) => record(x) && isNumber(x.minutes) && isBoolean(x.active),
        ),
    )
  );
}
