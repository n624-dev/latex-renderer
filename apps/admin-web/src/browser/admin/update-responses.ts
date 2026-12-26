type UpdateMode = "notify" | "automatic";

export interface UpdatePolicy {
  channel: "stable";
  mode: UpdateMode;
}

export interface UpdateToolchain {
  node?: { version?: string } | null;
  corepack?: { version?: string | null } | null;
  apt?: {
    status: string;
    nodeVersion?: string;
    corepackVersion?: string;
  } | null;
  update?: { status: string; checkedAt: string } | null;
}

export interface UpdateState {
  installed?: { version?: string; releaseId?: string } | null;
  available?: { version?: string; unavailableReason?: string | null } | null;
  policy?: UpdatePolicy | null;
  policyReason?: string | null;
  updater?: { status?: string; running?: { version?: string } | null } | null;
  toolchain?: UpdateToolchain | null;
  previousReleaseId?: string | null;
  previousRollbackCompatible?: boolean;
  lastError?: string | null;
  persistenceError?: string | null;
  activeOperationId: string | null;
  lastOperationId?: string | null;
  lastOperationOutcome?: string | null;
}

export interface UpdateOperation {
  id: string;
  status: "running" | "unconfirmed" | "failed" | "succeeded";
  outcome?: {
    application?: string;
    complete?: boolean;
    updater?: string;
  } | null;
  type?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  // Display data only. The progress view reads what it understands of it.
  progress?: unknown;
  log?: string;
  error?: string | null;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const isString = (value: unknown) => typeof value === "string";
const isBoolean = (value: unknown) => typeof value === "boolean";
const optional = (value: unknown, check: (value: unknown) => boolean) =>
  value === undefined || check(value);
const nullable = (value: unknown, check: (value: unknown) => boolean) =>
  value === undefined || value === null || check(value);
const versionInfo = (value: unknown) =>
  record(value) && optional(value.version, isString);

export function isUpdateMode(value: unknown): value is UpdateMode {
  return value === "notify" || value === "automatic";
}

export function isUpdatePolicy(value: unknown): value is UpdatePolicy {
  return (
    record(value) && value.channel === "stable" && isUpdateMode(value.mode)
  );
}

function isUpdateToolchain(value: unknown): value is UpdateToolchain {
  return (
    record(value) &&
    nullable(value.node, versionInfo) &&
    nullable(
      value.corepack,
      (corepack) => record(corepack) && nullable(corepack.version, isString),
    ) &&
    nullable(
      value.apt,
      (apt) =>
        record(apt) &&
        isString(apt.status) &&
        optional(apt.nodeVersion, isString) &&
        optional(apt.corepackVersion, isString),
    ) &&
    nullable(
      value.update,
      (update) =>
        record(update) && isString(update.status) && isString(update.checkedAt),
    )
  );
}

export function isUpdateState(value: unknown): value is UpdateState {
  // Older managers can omit fields. Validate the fields the screen consumes.
  return (
    record(value) &&
    nullable(
      value.installed,
      (installed) =>
        record(installed) &&
        versionInfo(installed) &&
        optional(installed.releaseId, isString),
    ) &&
    nullable(
      value.available,
      (available) =>
        record(available) &&
        versionInfo(available) &&
        nullable(available.unavailableReason, isString),
    ) &&
    nullable(value.policy, isUpdatePolicy) &&
    nullable(value.policyReason, isString) &&
    nullable(
      value.updater,
      (updater) =>
        record(updater) &&
        optional(updater.status, isString) &&
        nullable(updater.running, versionInfo),
    ) &&
    nullable(value.toolchain, isUpdateToolchain) &&
    nullable(value.previousReleaseId, isString) &&
    optional(value.previousRollbackCompatible, isBoolean) &&
    nullable(value.lastError, isString) &&
    nullable(value.persistenceError, isString) &&
    (value.activeOperationId === null || isString(value.activeOperationId)) &&
    nullable(value.lastOperationId, isString) &&
    nullable(value.lastOperationOutcome, isString)
  );
}

export function isCheckedUpdate(value: unknown): value is { version: string } {
  return record(value) && isString(value.version) && value.version !== "";
}

export function updateReceiptId(value: unknown): string | null {
  return record(value) &&
    typeof value.id === "string" &&
    /^updop_[A-Za-z0-9_-]+$/.test(value.id)
    ? value.id
    : null;
}

export function isUpdateOperation(value: unknown): value is UpdateOperation {
  return (
    record(value) &&
    isString(value.id) &&
    value.id !== "" &&
    (value.status === "running" ||
      value.status === "unconfirmed" ||
      value.status === "failed" ||
      value.status === "succeeded") &&
    nullable(
      value.outcome,
      (outcome) =>
        record(outcome) &&
        optional(outcome.application, isString) &&
        optional(outcome.complete, isBoolean) &&
        optional(outcome.updater, isString),
    ) &&
    optional(value.type, isString) &&
    nullable(value.startedAt, isString) &&
    nullable(value.finishedAt, isString) &&
    optional(value.log, isString) &&
    nullable(value.error, isString)
  );
}
