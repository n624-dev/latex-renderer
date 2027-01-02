import { liveOperations } from "./audit-operations.js";
import {
  brandingKey,
  publicBrand,
  storedBrand,
  type StoredBrand,
  AppError,
  newId,
  nowIso,
} from "@latex-renderer/shared";
import type { MaintenanceMode } from "@latex-renderer/contracts";
import type {
  FontFetchPolicyView,
  SaveFontFetchPolicy,
} from "@latex-renderer/contracts/font-supply";
import {
  rendererOutputReportedState,
  rendererOutputStatus,
  type RendererOutputState,
} from "../../../../deploy/scripts/renderer-output-settings.mjs";
import {
  isWorkerHeartbeatFresh,
  isWorkerOutputUnavailable,
} from "../../../../deploy/scripts/worker-health.mjs";
import {
  parsePsiLimit,
  type PsiLimit,
} from "../../../../packages/server-setup-core/src/psi-limit.mjs";
import {
  admissionStatus,
  type AdmissionSnapshot,
} from "../../../../deploy/scripts/host-resources.mjs";
import type { AdminActor, AdminDependencies } from "../types.js";
import { createReverseProxyStatus } from "./reverse-proxy-status.js";
import {
  maintenanceMode,
  fontFetchPolicyKey,
  fontsourceContinuity,
  readFontFetchPolicy,
  readStoredFontFetchPolicy,
  draftRetentionPolicyRevisionKey,
  pinningKey,
  userLimitKeys,
  type UserLimitKey,
  userRetentionKeys,
  type UserRetentionKey,
  resolveSettingDefinition,
  resourceShortageLimit,
  runtimeSettingDefinitions,
  runtimeSettingKeys,
  type AuditLogQuery,
  type RetentionSettingKey,
  type RuntimeSettingDefinition,
  type RuntimeSettingKey,
  type RuntimeSettingValue,
  type SettingRow,
} from "@latex-renderer/database";

export const ticketRevocationMinimumSeconds = 35 * 60;

function invalidConfigState(): AppError {
  return new AppError(
    "CONFIG_STATE_INVALID",
    "Current resource limit is invalid",
    409,
  );
}

function effectiveConfigEntry<K extends RuntimeSettingKey>(
  key: K,
  definition: RuntimeSettingDefinition<RuntimeSettingValue<K>>,
  row?: SettingRow,
) {
  try {
    return resolveSettingDefinition(key, definition, row);
  } catch {
    throw invalidConfigState();
  }
}

function validateConfigValue(
  value: PsiLimit,
  {
    minimum,
    maximum,
    minimumEnabled = 0,
    allowOff,
  }: RuntimeSettingDefinition<PsiLimit>,
) {
  if (
    allowOff
      ? parsePsiLimit(value) !== value
      : typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < minimum ||
        value > maximum ||
        (value !== 0 && value < minimumEnabled)
  )
    throw new AppError(
      "CONFIG_OUT_OF_RANGE",
      "Configuration value is outside its safe range",
      400,
      { minimum, maximum },
    );
}

function requireOwnerToRaiseLimit(
  actor: AdminActor,
  previous: PsiLimit,
  value: PsiLimit,
  { minimumEnabled }: RuntimeSettingDefinition<PsiLimit>,
): void {
  // Turning a check off is less restrictive than every other value.
  const allowed = (limit: PsiLimit) =>
    limit === "off" || (limit === 0 && minimumEnabled !== undefined)
      ? Infinity
      : limit;
  if (allowed(value) > allowed(previous) && actor.role !== "owner")
    throw new AppError(
      "OWNER_REQUIRED",
      "Only an owner can relax resource limits",
      403,
    );
}

export function userLimit(
  database: AdminDependencies["database"],
  userId: string,
  key: UserLimitKey,
  { unit, minimum, maximum, fallback }: RuntimeSettingDefinition,
) {
  const limit = database.settings.userLimit(userId, key, fallback);
  if (!Number.isSafeInteger(limit.hostValue) || limit.hostValue <= 0)
    throw invalidConfigState();
  const used =
    key === "max_user_storage_bytes"
      ? database.jobs.storageUsageForUser(userId)
      : database.jobs.countActiveForUser(userId);
  return { ...limit, used, unit, minimum, maximum };
}

export function userRetention(deps: AdminDependencies, userId: string) {
  const definitions = runtimeSettingDefinitions(deps);
  const settings = deps.database.settings;
  const overrides = settings.userRetention(userId);
  return userRetentionKeys.map((key) => {
    const inherited = effectiveConfigEntry(
      key,
      definitions[key],
      settings.get(key),
    );
    const override = overrides.get(key) ?? null;
    return {
      key,
      hostValue: inherited.value,
      override,
      value: Math.min(inherited.value, override ?? Infinity),
      source:
        override !== null && override <= inherited.value
          ? "user"
          : inherited.source,
      minimum: inherited.minimum,
      maximum: inherited.value,
      unit: inherited.unit,
    };
  });
}

export function userLimits(deps: AdminDependencies, userId: string) {
  const definitions = runtimeSettingDefinitions(deps);
  return userLimitKeys.map((key) =>
    userLimit(deps.database, userId, key, definitions[key]),
  );
}

export class AdminSystemService {
  readonly reverseProxyStatus;

  constructor(private readonly deps: AdminDependencies) {
    this.reverseProxyStatus =
      deps.deploymentMode === "standalone"
        ? createReverseProxyStatus(deps.publicOrigin)
        : () => Promise.resolve(null);
  }

  async status() {
    const [rendering, health, httpServices] = await Promise.all([
      this.renderingHealth(),
      this.deps.healthComponents?.() ?? null,
      this.deps.httpServices?.() ?? { managed: false, services: [] },
    ]);
    const heartbeat = this.deps.database.settings.value<{
      at?: string;
      stopping?: boolean;
      output?: RendererOutputState;
    } | null>("worker_heartbeat", null);
    const output =
      isWorkerHeartbeatFresh(heartbeat?.at) && heartbeat?.stopping !== true
        ? heartbeat?.output
        : undefined;
    return {
      writeEnabled: this.deps.writeEnabled,
      maintenance: maintenanceMode(this.deps.database),
      worker: rendering.mode,
      rendering: {
        ...rendering,
        queues: this.deps.database.worker.queueStatus(),
        admission: admissionStatus(
          this.deps.database.settings.value<Partial<AdmissionSnapshot> | null>(
            "worker_admission",
            null,
          ),
        ),
        shortageLimit: resourceShortageLimit(this.deps.database),
        output: rendererOutputStatus(
          rendererOutputReportedState(process.env, output),
        ),
      },
      jobs: this.deps.database.jobs.statusCounts(),
      cleanupBacklog: this.deps.database.cleanupBacklog(
        this.deps.artifactRetentionHours,
      ),
      httpServices,
      health,
      managementWork: this.deps.managementWork?.() ?? [],
    };
  }
  config() {
    const items = this.deps.database.settings.listMutable();
    const definitions = runtimeSettingDefinitions(this.deps);
    return {
      items,
      effective: runtimeSettingKeys.map((key) =>
        effectiveConfigEntry(
          key,
          definitions[key],
          items.find((item) => item.key === key),
        ),
      ),
    };
  }
  async audit(query: AuditLogQuery, actor?: AdminActor) {
    const includeBackupFailure =
      actor?.role === "owner" &&
      (actor.type === "user" ||
        actor.scopes?.includes("admin:*") === true ||
        actor.scopes?.includes("admin:system:read") === true);
    const ids = await liveOperations(this.deps);
    const { database } = this.deps;
    return database.readSnapshot(() =>
      database.auditLogs.search(query, ids, includeBackupFailure),
    );
  }
  ticketKeys() {
    return {
      activeKid: this.deps.activeTicketKid,
      verificationKids: this.deps.verificationTicketKids,
      minRevocationSeconds: ticketRevocationMinimumSeconds,
    };
  }
  async renderingHealth() {
    const heartbeat = this.deps.database.settings.value<{
        workerId: string;
        at: string;
        stopping?: boolean;
        output?: RendererOutputState;
      } | null>("worker_heartbeat", null),
      mode = this.deps.database.settings.value<string>(
        "worker_mode",
        "running",
      ),
      fresh =
        isWorkerHeartbeatFresh(heartbeat?.at) && heartbeat?.stopping !== true;
    const status = await this.deps.workerStatus?.();
    const outputUnavailable =
      !status &&
      mode === "running" &&
      fresh &&
      isWorkerOutputUnavailable(heartbeat?.output);
    const reason = outputUnavailable ? "output_unavailable" : status?.reason;
    return {
      operational:
        (status?.operational ?? (fresh && !outputUnavailable)) &&
        mode === "running",
      state:
        status?.state ?? (fresh && !outputUnavailable ? mode : "unavailable"),
      ...(reason && { reason }),
      mode,
      fresh,
      lastHeartbeatAt: heartbeat?.at ?? null,
    };
  }

  private changeUserLimit(
    actor: AdminActor,
    userId: string,
    key: UserLimitKey,
    value: number | undefined,
    reason: string,
  ) {
    const { database } = this.deps;
    return database.transaction(() => {
      const principal = database.users.get(actor.userId);
      if (principal?.status !== "active" || principal.role !== actor.role)
        throw new AppError(
          "ADMIN_FORBIDDEN",
          "Admin access is not permitted",
          403,
        );
      const target = database.users.get(userId);
      if (!target)
        throw new AppError("USER_NOT_FOUND", "User does not exist", 404);
      if (target.role === "owner" && actor.role !== "owner")
        throw new AppError(
          "OWNER_REQUIRED",
          "Only an owner can perform this operation",
          403,
        );
      const definition = runtimeSettingDefinitions(this.deps)[key];
      if (value !== undefined) validateConfigValue(value, definition);
      const before = database.settings.userLimit(
        userId,
        key,
        definition.fallback,
      );
      const next = value ?? before.hostValue;
      requireOwnerToRaiseLimit(
        actor,
        Math.min(before.value, before.hostValue),
        next,
        definition,
      );
      database.settings.setUserLimit(
        userId,
        key,
        value,
        actor.role === "owner",
      );
      const result = userLimit(database, userId, key, definition);
      this.auditConfigChange(
        actor,
        value === undefined ? "system.config.reset" : "system.config_updated",
        key,
        {
          userId,
          oldValue: before.value,
          newValue: result.value,
          oldOverride: before.override,
          newOverride: result.override,
          reason,
        },
      );
      return { userId, ...result };
    });
  }

  scopedConfig(
    key: RuntimeSettingKey,
    userId: string | undefined,
    value: PsiLimit | undefined,
    write?: { actor: AdminActor; reason: string },
  ) {
    if (value === "off")
      throw new AppError(
        "CONFIG_OUT_OF_RANGE",
        "Configuration value is outside its safe range",
        400,
      );
    const limit = userLimitKeys.find((name) => name === key);
    if (limit && userId !== undefined && write)
      return this.changeUserLimit(
        write.actor,
        userId,
        limit,
        value,
        write.reason,
      );
    const setting = userRetentionKeys.find((name) => name === key);
    if (!setting || (userId === undefined && setting !== pinningKey))
      throw new AppError("INVALID_REQUEST", "Unsupported retention scope", 400);
    const { database } = this.deps;
    const run = () => {
      const { settings } = database;
      if (userId !== undefined) {
        const target = database.users.get(userId);
        if (!target)
          throw new AppError("USER_NOT_FOUND", "User does not exist", 404);
        if (write && target.role === "owner" && write.actor.role !== "owner")
          throw new AppError(
            "OWNER_REQUIRED",
            "Only an owner can perform this operation",
            403,
          );
      }
      const pinning = setting === pinningKey;
      const inherited =
        userId === undefined
          ? runtimeSettingDefinitions(this.deps)[pinningKey].fallback
          : this.serverRetention(setting);
      const override =
        userId === undefined
          ? settings.value<number | null>(pinningKey, null)
          : (settings.userRetention(userId).get(setting) ?? null);
      const maximum = userId === undefined ? 1 : inherited;
      const currentValue = Math.min(maximum, override ?? inherited);
      const proposedValue = value ?? inherited;
      if (
        typeof proposedValue !== "number" ||
        !Number.isSafeInteger(proposedValue) ||
        proposedValue < (pinning ? 0 : 1) ||
        proposedValue > maximum
      )
        throw new AppError(
          "CONFIG_OUT_OF_RANGE",
          "Configuration value is outside its safe range",
          400,
        );
      const preview = {
        key,
        userId: userId ?? null,
        override,
        currentValue,
        proposedValue,
        unit: pinning ? "flag" : "hours",
        minimum: pinning ? 0 : 1,
        maximum,
        inherited,
        existingItemsChanged: 0,
        ...(setting === "source_retention_hours" && {
          sharedSourceDeadlineMayExtend: true,
        }),
      };
      if (!write) return preview;
      const { actor, reason } = write;
      // Resetting a dormant ban while the server also bans pinning is a relaxation.
      if (
        actor.role !== "owner" &&
        pinning &&
        (proposedValue > currentValue ||
          (userId !== undefined && (value ?? 1) > (override ?? 1)))
      )
        throw new AppError(
          "OWNER_REQUIRED",
          "Only an owner can relax resource limits",
          403,
        );
      if (userId !== undefined)
        settings.setUserRetention(userId, setting, value);
      else if (value === undefined) settings.delete(pinningKey);
      else settings.upsert(pinningKey, value, actor.id, nowIso());
      database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action:
          value === undefined ? "system.config.reset" : "system.config_updated",
        targetType: "system_setting",
        targetId: key,
        result: "success",
        metadata: {
          ...preview,
          newOverride: value ?? null,
          reason,
          restartRequired: false,
        },
      });
      return { ...preview, value: proposedValue, override: value ?? null };
    };
    return write ? database.transaction(run) : database.readSnapshot(run);
  }

  private serverRetention(key: UserRetentionKey) {
    return effectiveConfigEntry(
      key,
      runtimeSettingDefinitions(this.deps)[key],
      this.deps.database.settings.get(key),
    ).value;
  }

  previewRetention(key: RetentionSettingKey, value?: number) {
    const definitions = runtimeSettingDefinitions(this.deps);
    const definition = definitions[key];
    if (value !== undefined) validateConfigValue(value, definition);
    const rows = this.deps.database.settings.listMutable([
      key,
      "artifact_retention_hours",
      "project_artifact_retention_hours",
    ]);
    const configured = (setting: RetentionSettingKey) =>
      effectiveConfigEntry(
        setting,
        definitions[setting],
        rows.find((row) => row.key === setting),
      ).value;
    const currentValue = configured(key);
    const proposedValue = value ?? definition.fallback;
    const cappedHours = (
      artifactKey:
        "artifact_retention_hours" | "project_artifact_retention_hours",
    ) => {
      const cap = configured(artifactKey);
      return {
        current: Math.min(currentValue, cap),
        proposed: Math.min(proposedValue, cap),
      };
    };
    return {
      key,
      currentValue,
      proposedValue,
      unit: definition.unit,
      ...(definition.appliesToNewJobs
        ? { existingItemsChanged: 0 }
        : {
            appliesTo:
              key === "project_output_mode" ? "new_projects" : "cleanup",
          }),
      ...(key === "log_retention_hours" || key === "preview_retention_hours"
        ? {
            effectiveHours: {
              oneOff: cappedHours("artifact_retention_hours"),
              project: cappedHours("project_artifact_retention_hours"),
            },
          }
        : {}),
      ...(key === "source_retention_hours"
        ? { sharedSourceDeadlineMayExtend: true as const }
        : {}),
    };
  }

  updateConfig(
    actor: AdminActor,
    input: {
      key: RuntimeSettingKey;
      value: PsiLimit;
      reason: string;
    },
  ): void {
    const definition = runtimeSettingDefinitions(this.deps)[input.key];
    validateConfigValue(input.value, definition);
    this.deps.database.transaction(() => {
      const previous = effectiveConfigEntry(
        input.key,
        definition,
        this.deps.database.settings.get(input.key),
      ).value;
      if (!definition.appliesToNewJobs)
        requireOwnerToRaiseLimit(actor, previous, input.value, definition);
      this.deps.database.settings.upsert(
        input.key,
        input.value,
        actor.id,
        nowIso(),
      );
      this.advanceDraftRetentionPolicy(
        input.key,
        previous,
        input.value,
        actor.id,
      );
      this.auditConfigChange(actor, "system.config_updated", input.key, {
        oldValue: previous,
        newValue: input.value,
        reason: input.reason,
        ...(definition.appliesToNewJobs && { existingItemsChanged: 0 }),
      });
    });
  }

  resetConfig(
    actor: AdminActor,
    { key, reason }: { key: RuntimeSettingKey; reason: string },
  ) {
    const { database } = this.deps;
    const definition = runtimeSettingDefinitions(this.deps)[key];
    return database.transaction(() => {
      const previous = effectiveConfigEntry(
        key,
        definition,
        database.settings.get(key),
      ).value;
      const entry = effectiveConfigEntry(key, definition);
      if (!definition.appliesToNewJobs)
        requireOwnerToRaiseLimit(actor, previous, entry.value, definition);
      database.settings.delete(key);
      this.advanceDraftRetentionPolicy(key, previous, entry.value, actor.id);
      this.auditConfigChange(actor, "system.config.reset", key, {
        oldValue: previous,
        newValue: entry.value,
        reason,
        ...(definition.appliesToNewJobs && { existingItemsChanged: 0 }),
      });
      return entry;
    });
  }

  private advanceDraftRetentionPolicy(
    key: RuntimeSettingKey,
    previous: PsiLimit,
    next: PsiLimit,
    actorId: string,
  ): void {
    if (
      previous === next ||
      (key !== "draft_preview_retention_hours" &&
        key !== "draft_preview_keep_generations" &&
        key !== "draft_preview_max_retained_bytes_per_project")
    )
      return;
    const { settings } = this.deps.database;
    settings.upsert(
      draftRetentionPolicyRevisionKey,
      settings.value(draftRetentionPolicyRevisionKey, 0) + 1,
      actorId,
      nowIso(),
    );
  }

  setBrand(
    actor: AdminActor,
    reason: string,
    expected: SettingRow | undefined,
    name?: string,
    images?: StoredBrand["images"] | null,
  ) {
    const { database } = this.deps;
    return database.transaction(() => {
      const current = database.settings.get(brandingKey);
      if (
        current?.updated_at !== expected?.updated_at ||
        current?.updated_by !== expected?.updated_by ||
        current?.value_json !== expected?.value_json
      )
        throw new AppError(
          "BRANDING_CONFLICT",
          "Server name or icon changed during inspection",
          409,
        );
      const previous = storedBrand(database);
      const selected = images === undefined ? previous.images : images;
      if (name === undefined) database.settings.delete(brandingKey);
      else
        database.settings.upsert(
          brandingKey,
          { name, ...(selected && { images: selected }) },
          actor.id,
          nowIso(),
        );
      const next = publicBrand(storedBrand(database));
      this.auditConfigChange(
        actor,
        name === undefined ? "system.config.reset" : "system.config_updated",
        brandingKey,
        {
          reason,
          oldValue: JSON.stringify(publicBrand(previous)),
          newValue: JSON.stringify(next),
        },
      );
      return next;
    });
  }

  fontFetchPolicy(): FontFetchPolicyView {
    const { database } = this.deps;
    return database.readSnapshot(() => ({
      ...readFontFetchPolicy(database),
      fontsourcePaused: fontsourceContinuity(database.raw).paused,
    }));
  }

  saveFontFetchPolicy(
    actor: AdminActor,
    { expectedRevision, enabled, providers, allowUsers }: SaveFontFetchPolicy,
    current: () => boolean,
  ): FontFetchPolicyView {
    const { database } = this.deps;
    return database.transaction(() => {
      const user = database.users.get(actor.userId);
      if (!current() || user?.status !== "active" || user.role !== actor.role)
        throw new AppError(
          "ADMIN_FORBIDDEN",
          "Admin access is not permitted",
          403,
        );
      const previous = readStoredFontFetchPolicy(database);
      if (expectedRevision !== previous.revision)
        throw new AppError(
          "FONT_FETCH_POLICY_CONFLICT",
          "Check the status before retrying.",
          409,
        );
      // A hidden selection can only come from the locked previous revision.
      const stored = [...providers];
      const index = previous.providers.indexOf("debian-main");
      if (index >= 0) stored.splice(index, 0, "debian-main");
      const next = {
        enabled,
        providers: stored,
        allowUsers,
        revision: expectedRevision + 1,
      };
      database.settings.upsert(fontFetchPolicyKey, next, actor.id, nowIso());
      this.auditConfigChange(
        actor,
        "system.config_updated",
        fontFetchPolicyKey,
        {
          oldValue: JSON.stringify(previous),
          newValue: JSON.stringify(next),
        },
      );
      return this.fontFetchPolicy();
    });
  }

  private auditConfigChange(
    actor: AdminActor,
    action: "system.config_updated" | "system.config.reset",
    key: RuntimeSettingKey | typeof brandingKey | typeof fontFetchPolicyKey,
    metadata: {
      userId?: string;
      oldOverride?: number | null;
      newOverride?: number | null;
      oldValue: number | string;
      newValue: number | string;
      reason?: string;
      existingItemsChanged?: number;
    },
  ): void {
    this.deps.database.audit({
      actorType: actor.type,
      actorId: actor.id,
      action,
      targetType: "system_setting",
      targetId: key,
      result: "success",
      metadata: { ...metadata, restartRequired: false },
    });
  }

  maintenance(
    actor: AdminActor,
    action: "enable" | "disable",
    mode: MaintenanceMode,
    reason?: string,
  ): MaintenanceMode {
    if (action === "enable" && (reason === undefined || reason.trim() === ""))
      throw new AppError(
        "MAINTENANCE_REASON_REQUIRED",
        "Maintenance reason is required",
        400,
      );
    const actual: MaintenanceMode = action === "disable" ? "normal" : mode;
    this.deps.database.transaction(() => {
      this.deps.database.settings.upsert(
        "maintenance_mode",
        actual,
        actor.id,
        nowIso(),
      );
      if (actual === "lockdown") {
        this.deps.database.settings.upsert(
          "lockdown_generation",
          newId("stop"),
          actor.id,
          nowIso(),
        );
        this.deps.database.worker.interruptActive();
      }
      this.deps.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: `maintenance.${action}d`,
        targetType: "system",
        targetId: "maintenance",
        result: "success",
        metadata: {
          mode: actual,
          ...(reason === undefined ? {} : { reason: reason.trim() }),
        },
      });
    });
    return actual;
  }

  worker(actor: AdminActor, action: "pause" | "resume" | "drain"): string {
    const mode =
      action === "resume"
        ? "running"
        : action === "pause"
          ? "paused"
          : "draining";
    this.deps.database.transaction(() => {
      this.deps.database.settings.upsert(
        "worker_mode",
        mode,
        actor.id,
        nowIso(),
      );
      this.deps.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action:
          action === "pause"
            ? "worker.paused"
            : action === "resume"
              ? "worker.resumed"
              : "worker.drained",
        targetType: "system",
        targetId: "worker",
        result: "success",
      });
    });
    return mode;
  }

  revokeTicketKey(
    actor: AdminActor,
    kid: string,
    input: { reason: string; expiresAt: string },
  ): void {
    if (actor.role !== "owner")
      throw new AppError(
        "OWNER_REQUIRED",
        "Only an owner can revoke a ticket signing key",
        403,
      );
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(kid))
      throw new AppError("INVALID_KEY_ID", "Ticket key id is invalid", 400);
    if (kid === this.deps.activeTicketKid)
      throw new AppError(
        "ACTIVE_KEY_REVOCATION_FORBIDDEN",
        "Switch the active signing key before revoking the previous key",
        409,
      );
    if (!this.deps.verificationTicketKids.includes(kid))
      throw new AppError(
        "TICKET_KEY_NOT_CONFIGURED",
        "Ticket key is not configured as a verification key",
        404,
      );
    if (
      Date.parse(input.expiresAt) <
      Date.now() + ticketRevocationMinimumSeconds * 1000
    )
      throw new AppError(
        "INVALID_EXPIRY",
        "Revocation must cover the 30 minute ticket lifetime and 5 minute clock skew",
        400,
      );
    this.deps.database.transaction(() => {
      this.deps.database.security.revokeTicketKey(
        kid,
        input.reason,
        input.expiresAt,
        nowIso(),
      );
      this.deps.database.audit({
        actorType: actor.type,
        actorId: actor.id,
        action: "ticket_key.revoked",
        targetType: "ticket_key",
        targetId: kid,
        result: "success",
        metadata: { expiresAt: input.expiresAt },
      });
    });
  }
}
