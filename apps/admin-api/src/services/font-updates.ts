import {
  fontRetirementStatus,
  fontsourceContinuity,
  readFontFetchPolicy,
  FontUpdates,
  runtimeSettingDefinitions,
} from "@latex-renderer/database";
import {
  fontUpdateViewLimit as limit,
  savedFontPreferencesSchema,
  type FontPreferences,
  fontUpdateViewSchema,
} from "@latex-renderer/contracts/font-supply";
import { AppError } from "@latex-renderer/shared";
import { userLimit } from "./system.js";
import type { AdminActor, AdminDependencies, AppActor } from "../types.js";

type Family = ReturnType<
  AdminDependencies["database"]["fonts"]["families"]
>[number];

export function automaticFontUpdateStatus(
  deps: AdminDependencies,
  actor: AppActor,
  { id, state, source, scope, update }: Family,
) {
  const inactive = (
    automaticReason: "manual" | "denied" | "disabled" | "unavailable",
    automaticActive: false | null = false,
  ) => ({ automaticActive, automaticReason });
  if (source === "manual") return inactive("manual");
  if (source === "offline-pack") return inactive("unavailable");
  // Only the owner receives the target. Do not consult the scheduler for
  // another owner's shared font, even when the viewer is an administrator.
  if (!update) return inactive("unavailable", null);
  try {
    const policy = readFontFetchPolicy(deps.database);
    const provider = policy.providers.find((value) => value === source);
    if (
      !policy.enabled ||
      !provider ||
      (actor.role === "user" &&
        (!policy.allowUsers || provider === "fontsource"))
    )
      return inactive("denied");
    if (!update.automatic) return inactive("disabled");
    if (
      state !== "ready" ||
      !deps.fontUpdateActivity ||
      (provider === "fontsource" &&
        fontsourceContinuity(deps.database.raw).paused)
    )
      return inactive("unavailable");
    const active = deps.fontUpdateActivity({
      ownerId: actor.userId,
      targetId: update.targetId,
      revision: update.revision,
      fontId: id,
      provider,
      scope,
      policyRevision: policy.revision,
    });
    return active === true
      ? { automaticActive: true }
      : inactive("unavailable", active === false ? false : null);
  } catch {
    return inactive("unavailable", null);
  }
}

function fontPolicy(db: AdminDependencies["database"]) {
  return {
    sources: "unconfigured",
    fontsourcePaused: fontsourceContinuity(db.raw).paused,
    effective: {
      acquisition: "disabled",
      normalUpdates: "disabled",
      securityUpdates: "disabled",
      automaticRepair: "disabled",
      activation: "disabled",
    },
  } as const;
}

export function fontUpdateView(
  deps: AdminDependencies,
  { userId, type }: AdminActor,
  linkFamilies = false,
) {
  const db = deps.database;
  try {
    return db.readSnapshot(() => {
      const key = "max_user_storage_bytes";
      const { used: usedBytes, value: limitBytes } = userLimit(
        db,
        userId,
        key,
        runtimeSettingDefinitions(deps)[key],
      );
      const rows = db.raw
        .prepare(
          `SELECT id,provider,revision,enabled,normal_updates,security_updates,pin_json IS NOT NULL AS pinned
        FROM font_update_targets WHERE owner_user_id=? ORDER BY id DESC LIMIT ?`,
        )
        .all(userId, limit + 1);
      const updates = new FontUpdates(db.raw);
      // A selection can predate every operation in the recent window.
      const slot = db.raw.prepare(
        "SELECT revision FROM font_update_operations WHERE target_id=? AND role IN ('active','last_good','staged') AND role=?",
      );
      // Match the representative returned by the shared family list in this
      // same owner snapshot, even if activation predates the recent history.
      const shared =
        linkFamilies && type === "user"
          ? db.raw.prepare(
              `SELECT f.id FROM font_update_operations o
         JOIN font_update_registrations r ON r.operation_id=o.id AND r.position=0
         JOIN font_versions f ON f.id=r.font_id
         WHERE o.target_id=? AND o.role='active' AND o.status='succeeded'
           AND f.scope='shared' AND f.state IN ('ready','disabled')`,
            )
          : undefined;
      const targets = rows.slice(0, limit).map((row) => {
        const id = Number(row.id);
        const sharedFontId = shared?.get(id)?.id;
        const history = updates.history(id);
        const retirement = fontRetirementStatus(db, userId, id);
        return {
          id,
          provider: row.provider,
          ...(sharedFontId ? { sharedFontId } : {}),
          ...(retirement ? { retirement } : {}),
          revision: row.revision,
          configured: {
            enabled: row.enabled === 1,
            normalUpdates: row.normal_updates === 1,
            securityUpdates: row.security_updates === 1,
            pinned: row.pinned === 1,
          },
          activeRevision: slot.get(id, "active")?.revision ?? null,
          lastGoodRevision: slot.get(id, "last_good")?.revision ?? null,
          historyTruncated: history.length > limit,
          history: history
            .slice(0, limit)
            .map(
              ({
                type,
                status,
                role,
                startedAt,
                finishedAt,
                error,
                retired,
                cancellationReason,
              }) => ({
                type,
                status,
                role,
                startedAt,
                finishedAt,
                failure: error,
                ...(retired ? { retired } : {}),
                ...(cancellationReason === null ? {} : { cancellationReason }),
              }),
            ),
        };
      });
      return fontUpdateViewSchema.parse({
        ...fontPolicy(db),
        readiness: "unknown",
        updateAvailability: "unknown",
        capacity: {
          usedBytes,
          limitBytes,
          remainingBytes: Math.max(0, limitBytes - usedBytes),
        },
        truncated: rows.length > limit,
        targets,
      });
    });
  } catch {
    throw new AppError(
      "FONT_UPDATE_STATUS_UNAVAILABLE",
      "Font storage is unavailable",
      503,
    );
  }
}

export function saveFontPreferences(
  { database: db }: AdminDependencies,
  actor: AdminActor,
  input: FontPreferences,
  current: () => boolean,
) {
  const {
    id,
    expectedRevision,
    enabled,
    normalUpdates,
    securityUpdates,
    reason,
  } = input;
  return db.transaction(() => {
    const user = db.users.get(actor.userId);
    if (!current() || user?.status !== "active" || user.role !== actor.role)
      throw new AppError(
        "ADMIN_FORBIDDEN",
        "Admin access is not permitted",
        403,
      );
    const owned = db.raw
      .prepare(
        `SELECT 1 FROM font_update_targets t
         WHERE t.id=? AND t.owner_user_id=? AND t.revision=?
           AND NOT EXISTS (SELECT 1 FROM font_update_operations
                           WHERE target_id=t.id AND status='running')`,
      )
      .get(id, actor.userId, expectedRevision);
    if (!owned)
      throw new AppError(
        "FONT_PREFERENCES_CONFLICT",
        "Check the status before retrying.",
        409,
      );
    const saved = new FontUpdates(db.raw).configure(id, expectedRevision, {
      enabled,
      normal: normalUpdates,
      security: securityUpdates,
      pin: "preserve",
    });
    const result = savedFontPreferencesSchema.parse({
      ...fontPolicy(db),
      id: saved.id,
      revision: saved.revision,
      configured: {
        enabled: saved.enabled === 1,
        normalUpdates: saved.normal_updates === 1,
        securityUpdates: saved.security_updates === 1,
        pinned: saved.pin_json !== null,
      },
    });
    db.audit({
      actorType: actor.type,
      actorId: actor.id,
      action: "font_update.preferences_saved",
      targetType: "font_update_target",
      targetId: String(id),
      result: "success",
      metadata: {
        expectedRevision,
        revision: saved.revision,
        enabled,
        normalUpdates,
        securityUpdates,
        reason,
      },
    });
    return result;
  });
}
