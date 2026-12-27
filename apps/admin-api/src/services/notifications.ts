import type { NotificationDelivery } from "./notification-delivery.js";
import { randomUUID } from "node:crypto";
import type { RendererDatabase } from "@latex-renderer/database";
import { AppError, nowIso } from "@latex-renderer/shared";
import { z } from "zod";
import type { AdminActor } from "../types.js";

const causes = {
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

type Cause = keyof typeof causes;
export type Observations = Partial<
  Record<Exclude<Cause, "worker_unavailable">, boolean | undefined>
> & { worker_unavailable?: boolean | "output_unavailable" | undefined };
const causeSchema = z.enum(Object.keys(causes) as Cause[]);
const entry = z.object({
  id: z.uuid(),
  cause: causeSchema,
  openedAt: z.iso.datetime(),
  seenAt: z.iso.datetime().nullable(),
  closedAt: z.iso.datetime().nullable(),
});
type Entry = z.infer<typeof entry>;
const stateSchema = z.object({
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

function present(item: Entry) {
  return { ...item, severity: causes[item.cause].severity };
}

export class Notifications {
  constructor(
    private readonly database: RendererDatabase,
    private readonly delivery?: NotificationDelivery,
  ) {}

  open(cause: Cause) {
    return this.read().entries.find(
      (item) => item.cause === cause && !item.closedAt,
    );
  }

  hasOpen(cause: Cause) {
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
    this.database.transaction(() => {
      const state = this.read();
      const at = nowIso();
      let changed = false;
      for (const cause of causeSchema.options) {
        const active = observations[cause];
        if (active === undefined || (state.versions[cause] ?? 0) >= version)
          continue;
        state.versions[cause] = version;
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
          (item) => item.cause === cause && !item.closedAt,
        );
        if (Boolean(active) === Boolean(open)) continue;
        const item = open ?? {
          id: randomUUID(),
          cause,
          openedAt: at,
          seenAt: null,
          closedAt: null,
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
            severity: causes[cause].severity,
            state: active ? "opened" : "resolved",
            time: at,
          });
        }
      }
      if (!changed) return;
      let closed = 0;
      state.entries = state.entries.filter(
        (item) => !item.closedAt || ++closed <= historyLimit,
      );
      this.database.settings.upsert(key, state, "system", at);
    });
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
