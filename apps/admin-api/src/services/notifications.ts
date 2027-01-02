import {
  fontFingerprint,
  fontNotificationScope,
  fontSignal,
  type FontEvidence,
} from "./font-notifications.js";
import {
  RendererFontStore,
  type FontRecheck,
} from "@latex-renderer/renderer-core";
import type { NotificationDelivery } from "./notification-delivery.js";
import {
  backupDetails,
  backupFields,
  type BackupDetails,
} from "./notification-transport.js";
import { createHash, randomUUID } from "node:crypto";
import type { RendererDatabase } from "@latex-renderer/database";
import { AppError, nowIso } from "@latex-renderer/shared";
import { z } from "zod";
import type { AdminActor } from "../types.js";

const generalCauses = {
  delivery_failed: { severity: "critical", audience: "owner" },
  font_unavailable: { severity: "warning", audience: "owner" },
  sign_in_pending: { severity: "warning", audience: "users" },
  update_failed: { severity: "critical", audience: "update" },
  update_withheld: { severity: "warning", audience: "update" },
  image_failed: { severity: "critical", audience: "tex-environment" },
  image_withheld: { severity: "warning", audience: "tex-environment" },
  security_fix_missing: { severity: "critical", audience: "tex-environment" },
  security_check_failed: { severity: "warning", audience: "tex-environment" },
  backup_failed: { severity: "critical", audience: "owner" },
  backup_stale: { severity: "warning", audience: "owner" },
  storage_low: { severity: "warning", audience: "system" },
  worker_unavailable: { severity: "critical", audience: "system" },
  updater_unavailable: { severity: "critical", audience: "update" },
} as const;

const causes = {
  ...generalCauses,
  font_update_available: { severity: "info", audience: "owner" },
  font_license_changed: { severity: "critical", audience: "owner" },
  font_security_issue: { severity: "critical", audience: "owner" },
  font_original_damaged: { severity: "critical", audience: "owner" },
  font_compatibility_changed: { severity: "critical", audience: "owner" },
  font_auto_update_failed: { severity: "critical", audience: "owner" },
  font_auto_repair_failed: { severity: "critical", audience: "owner" },
} as const;
type Cause = keyof typeof causes;
export type Observations = Partial<
  Record<
    Exclude<keyof typeof generalCauses, "worker_unavailable">,
    boolean | undefined
  >
> &
  BackupDetails & {
    backupRetrying?: true;
    verificationFailed?: boolean;
    verifiedAt?: string;
    fonts?: readonly FontEvidence[];
    worker_unavailable?: boolean | "output_unavailable" | undefined;
  };
const causeSchema = z.enum(Object.keys(causes) as Cause[]);
const entry = z
  .object({
    id: z.uuid(),
    cause: causeSchema,
    fontScope: z.enum(["shared", "private"]).optional(),
    fingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    openedAt: z.iso.datetime(),
    seenAt: z.iso.datetime().nullable(),
    closedAt: z.iso.datetime().nullable(),
    ...backupFields,
  })
  .transform((item) => {
    if (item.cause !== "backup_failed" || item.closedAt) {
      delete item.backupFailure;
      delete item.nextBackupAt;
    }
    return item;
  });
type Entry = z.infer<typeof entry>;
// Keep the existing on-disk cause and delivery subscription. Older
// releases can parse the entry and won't resolve it on creation success.
const verificationFingerprint = createHash("sha256")
  .update("backup_verification_failed")
  .digest("hex");
const stateSchema = z.object({
  verificationVersion: z.int().nonnegative().optional(),
  fontVersions: z
    .record(z.string().regex(/^[a-f0-9]{64}$/), z.int().nonnegative())
    .optional(),
  versions: z.partialRecord(causeSchema, z.int().nonnegative()),
  entries: z.array(entry),
});
type State = z.infer<typeof stateSchema>;
const key = "admin_notifications";
const sequence = "admin_notification_sequence";
const historyLimit = 64;

function visible(actor: AdminActor, cause: Cause) {
  const allows = (scope: string) =>
    actor.type === "user" ||
    actor.scopes?.includes("admin:*") ||
    actor.scopes?.includes(scope) === true;
  if (!allows("admin:system:read")) return false;
  const { audience } = causes[cause];
  return audience === "owner"
    ? actor.role === "owner"
    : allows(`admin:${audience}:read`);
}

function publicCause(item: Entry): Cause | "backup_verification_failed" {
  return item.cause === "backup_failed" &&
    item.fingerprint === verificationFingerprint
    ? "backup_verification_failed"
    : item.cause;
}

function present(item: Entry) {
  const { id, cause, openedAt, seenAt, closedAt } = item;
  return {
    id,
    cause: publicCause(item),
    openedAt,
    seenAt,
    closedAt,
    severity: causes[cause].severity,
    ...(item.fontScope && { fontScope: item.fontScope }),
    ...(cause === "backup_failed" &&
      !item.fingerprint &&
      !closedAt &&
      backupDetails(item)),
  };
}

export class Notifications {
  constructor(
    private readonly database: RendererDatabase,
    private readonly delivery?: NotificationDelivery,
  ) {}

  open(cause: ReturnType<typeof publicCause>) {
    const item = this.read().entries.find(
      (item) => !item.closedAt && publicCause(item) === cause,
    );
    return item && present(item);
  }

  hasOpen(cause: ReturnType<typeof publicCause>) {
    return this.open(cause) !== undefined;
  }

  private read(): State {
    return stateSchema.parse(
      this.database.settings.value(key, { versions: {}, entries: [] }),
    );
  }

  // Reserve before asynchronous probes. A slow reply from another process
  // must not undo a newer observation, even after history has been pruned.
  beginPoll() {
    return this.database.transaction(() => {
      const version = this.database.settings.value<number>(sequence, 0) + 1;
      this.database.settings.upsert(sequence, version, "system", nowIso());
      return version;
    });
  }

  observe(version: number, observations: Observations) {
    this.#record(version, observations);
  }

  recheckFont(
    root: string,
    owner: string,
    request: Omit<FontRecheck, "observe">,
  ) {
    const { fontId, signal, expiresAt } = request;
    const cause = "font_original_damaged";
    const fingerprint = fontFingerprint(cause, fontId);
    const previous = this.read().fontVersions?.[fingerprint];
    const store = new RendererFontStore(this.database, root, 0, 0);
    return store.diagnose(owner, undefined, {
      fontId,
      signal,
      expiresAt,
      authorizationRevision: (user: string, id: string) => {
        const revision = request.authorizationRevision(user, id);
        if (
          request.fontId === id &&
          request.signal === signal &&
          request.expiresAt === expiresAt
        )
          return revision;
        return undefined;
      },
      observe: (result, order) => {
        this.#record(
          0,
          {},
          {
            fontId,
            fingerprint,
            previous,
            order,
            active: result !== "verified",
          },
        );
      },
    });
  }

  #record(
    version: number,
    observations: Observations,
    recheck?: {
      fontId: string;
      fingerprint: string;
      previous: number | undefined;
      order: number;
      active: boolean;
    },
  ) {
    const apply = () => {
      const state = this.read();
      const at = nowIso();
      let changed = false;
      const signals: {
        cause: Cause;
        active: boolean | "output_unavailable";
        fingerprint?: string;
        target?: string | number;
      }[] = [];
      if (recheck) {
        const { fingerprint, previous, order, active } = recheck;
        const versions: Record<string, number> = (state.fontVersions ??= {});
        if (versions[fingerprint] !== previous || order <= (previous ?? -1))
          throw new AppError("FONT_CONFLICT", "Font observation changed", 409);
        versions[fingerprint] = order;
        signals.push({
          cause: "font_original_damaged",
          fingerprint,
          active,
          target: recheck.fontId,
        });
      }
      for (const cause of Object.keys(
        generalCauses,
      ) as (keyof typeof generalCauses)[]) {
        const active = observations[cause];
        if (active === undefined || (state.versions[cause] ?? 0) >= version)
          continue;
        state.versions[cause] = version;
        signals.push({ cause, active });
      }
      if (
        observations.verificationFailed !== undefined &&
        version > (state.verificationVersion ?? 0)
      ) {
        state.verificationVersion = version;
        signals.push({
          cause: "backup_failed",
          fingerprint: verificationFingerprint,
          active: observations.verificationFailed,
        });
      }
      for (const evidence of observations.fonts ?? []) {
        const signal = fontSignal(evidence);
        if (!signal) continue;
        const versions: Record<string, number> = (state.fontVersions ??= {});
        if ((versions[signal.fingerprint] ?? -1) >= signal.order) continue;
        versions[signal.fingerprint] = signal.order;
        signals.push(signal);
      }
      for (const { cause, active, fingerprint, target } of signals) {
        changed = true;
        // Storage already explains this outage. Preserve any existing Worker
        // incident and reject older replies without opening a second one.
        if (
          active === "output_unavailable" &&
          state.entries.some(
            (item) => item.cause === "storage_low" && !item.closedAt,
          )
        )
          continue;
        const open = state.entries.find(
          (item) =>
            item.cause === cause &&
            item.fingerprint === fingerprint &&
            !item.closedAt,
        );
        const verification =
          cause === "backup_failed" && fingerprint === verificationFingerprint;
        // A reboot clears systemd's failure. An old receipt cannot close
        // an incident that was opened after that success.
        if (
          verification &&
          open &&
          !active &&
          observations.verifiedAt &&
          observations.verifiedAt < open.openedAt
        )
          continue;
        const details: BackupDetails =
          cause === "backup_failed" && !verification && active
            ? backupDetails(observations)
            : {};
        // Decide under the same lock as the opening. A retry can reveal a
        // missed failure, but cannot revise an already observed incident.
        if (
          cause === "backup_failed" &&
          !verification &&
          observations.backupRetrying &&
          (open || !details.backupFailure)
        )
          continue;
        if (open && cause === "backup_failed") {
          // Replace both fields together, including omissions. The queued
          // opening remains a snapshot of the first observation.
          delete open.backupFailure;
          delete open.nextBackupAt;
          Object.assign(open, details);
        }
        // Keep the routing hint even after deletion. Never store the registration ID.
        const fontScope =
          active && target !== undefined
            ? fontNotificationScope(this.database, target)
            : undefined;
        if (open && fontScope) open.fontScope = fontScope;
        if (Boolean(active) === Boolean(open)) continue;
        const item = open ?? {
          id: randomUUID(),
          cause,
          ...(fingerprint ? { fingerprint } : {}),
          ...(fontScope && { fontScope }),
          openedAt: at,
          seenAt: null,
          closedAt: null,
          ...details,
        };
        if (open) {
          open.closedAt = at;
          state.entries.splice(state.entries.indexOf(open), 1);
        }
        state.entries.unshift(item);
        if (
          this.delivery &&
          cause !== "sign_in_pending" &&
          cause !== "delivery_failed"
        ) {
          // A failed write also undoes the transition, so the next poll repeats it.
          this.delivery.enqueue({
            id: item.id,
            kind: cause,
            ...(verification && { verification: true as const }),
            severity: causes[cause].severity,
            state: active ? "opened" : "resolved",
            time: at,
            ...details,
          });
        }
      }
      if (!changed) return;
      let closed = 0;
      state.entries = state.entries.filter(
        (item) => !item.closedAt || ++closed <= historyLimit,
      );
      this.database.settings.upsert(key, state, "system", at);
    };
    // The scoped scan already holds BEGIN IMMEDIATE through its final checks.
    if (recheck) apply();
    else this.database.transaction(apply);
  }

  list(actor: AdminActor, all = false) {
    return this.read()
      .entries.filter(
        (item) => (all || !item.closedAt) && visible(actor, item.cause),
      )
      .map(present);
  }

  private find(state: State, actor: AdminActor, id: string) {
    const item = state.entries.find(
      (item) => item.id === id && visible(actor, item.cause),
    );
    if (!item) throw new AppError("NOT_FOUND", "Notification not found", 404);
    return item;
  }

  get(actor: AdminActor, id: string) {
    return present(this.find(this.read(), actor, id));
  }

  markSeen(actor: AdminActor, id: string) {
    return this.database.transaction(() => {
      const state = this.read();
      const item = this.find(state, actor, id);
      if (!item.seenAt) {
        item.seenAt = nowIso();
        this.database.settings.upsert(key, state, "system", item.seenAt);
      }
      return present(item);
    });
  }
}
