import { randomUUID } from "node:crypto";
import type { RendererDatabase } from "@latex-renderer/database";
import { storedBrand, standardName, nowIso } from "@latex-renderer/shared";
import { z } from "zod";
import {
  channels,
  kinds,
  readDeliverySettings,
  type DeliverySettings,
  type Channel,
} from "../../../../deploy/scripts/notification-settings.mjs";
import { Notifications } from "./notifications.js";
import {
  backupFields,
  deliveryMessage,
  isBackupOpening,
  postWebhook,
  sendMail,
  type DeliveryEvent,
} from "./notification-transport.js";

const retryMs = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000];
const limit = 256;
const eventFields = z.object({
  id: z.uuid(),
  kind: z.enum([...kinds, "test"] as const),
  state: z.enum(["opened", "resolved", "test"]),
  time: z.iso.datetime(),
  severity: z.enum(["warning", "critical", "info"]),
  verification: z.literal(true).optional().catch(undefined),
  ...backupFields,
});
function scopeDetails<T extends DeliveryEvent>(event: T) {
  if (event.kind !== "backup_failed" || !event.verification)
    delete event.verification;
  const allowed = isBackupOpening(event);
  if (!allowed || !event.backupFailure) delete event.backupFailure;
  if (!allowed || !event.nextBackupAt) delete event.nextBackupAt;
  return event;
}
const eventSchema = eventFields.transform((item) => scopeDetails(item));
const job = eventFields
  .extend({
    attempt: z.int().nonnegative(),
    due: z.int(),
    lease: z.uuid().optional(),
  })
  .transform((item) => scopeDetails(item));
const queue = z.object({
  target: z.uuid(),
  test: z.uuid().optional(),
  failed: z.boolean(),
  // Time of the last event given up on, until the owner has seen the failure
  // or a test succeeds. Another event getting through does not replace it.
  lost: z.iso.datetime().optional(),
  pending: z.array(job).max(limit),
});
type Queue = z.infer<typeof queue>;
const key = (channel: Channel) => "admin_delivery_" + channel;
// Events recorded while the settings could not be read.
const waitingKey = "admin_delivery_waiting";
// Keep the existing array format and record only the last drop per kind.
const waitingLossKey = "admin_delivery_waiting_lost";
const waitingLoss = z
  .partialRecord(z.enum(kinds), z.iso.datetime())
  .catch(() => ({}));

async function send(
  settings: DeliverySettings,
  channel: Channel,
  event: DeliveryEvent,
  origin: string,
  name = standardName,
) {
  const message = deliveryMessage(
    event,
    origin,
    settings[channel]?.locale,
    name,
  );
  if (channel === "webhook" && settings.webhook)
    return postWebhook(settings.webhook.destination, message);
  if (channel === "smtp" && settings.smtp)
    return sendMail(
      settings.smtp.destination,
      message,
      settings.smtp.locale,
      name,
    );
  throw new Error("No destination");
}

function append(q: Queue, event: DeliveryEvent) {
  if (q.pending.length >= limit) {
    q.lost = nowIso();
    return;
  }
  q.pending.push({ ...event, attempt: 0, due: 0 });
}

export class NotificationDelivery {
  private readonly store: Notifications;
  private inFlight = false;
  private hasPending = false;
  constructor(
    private readonly database: RendererDatabase,
    private readonly origin: string,
    private readonly settings: () => DeliverySettings = readDeliverySettings,
    private readonly transmit = send,
  ) {
    this.store = new Notifications(database);
  }

  private read(channel: Channel, target: string): Queue {
    const value = this.database.settings.value<unknown>(key(channel), null);
    const parsed = queue.safeParse(value);
    if (parsed.success && parsed.data.target === target) {
      const q = parsed.data;
      // Deselecting a kind can remove the last event awaiting a retry.
      if (!q.pending.length) q.failed = false;
      return q;
    }
    return { target, failed: value !== null && !parsed.success, pending: [] };
  }

  // Called in the same write transaction as the incident transition.
  enqueue(event: DeliveryEvent) {
    // Project onto the public fields before either queue can persist it.
    const events = [...this.waiting(), eventSchema.parse(event)];
    if (this.route(events)) return;
    if (events.length > limit) {
      const lost = this.waitingLosses();
      // The new transition displaced these events. Acknowledgement compares
      // against the time of that loss, which can be long before recovery.
      for (const { kind } of events.splice(0, events.length - limit)) {
        if (kind !== "test") lost[kind] = event.time;
      }
      this.database.settings.upsert(waitingLossKey, lost, "system", event.time);
    }
    this.database.settings.upsert(waitingKey, events, "system", event.time);
  }

  private waitingLosses() {
    return waitingLoss.parse(
      this.database.settings.value<unknown>(waitingLossKey, {}),
    );
  }

  private waiting() {
    return z
      .array(eventSchema)
      .catch([])
      .parse(this.database.settings.value<unknown>(waitingKey, []));
  }

  // Returns false while the settings cannot be read.
  private route(events: DeliveryEvent[]) {
    let settings: DeliverySettings;
    try {
      settings = this.settings();
    } catch {
      return false;
    }
    const waiting = this.database.settings.get(waitingKey);
    const lost = waiting && this.waitingLosses();
    for (const channel of channels) {
      const target = settings[channel];
      if (!target) continue;
      const selected = events.filter(
        ({ kind }) => kind !== "test" && target.kinds.includes(kind),
      );
      // A selected kind may have disappeared from the waiting array entirely.
      let lostAt = "";
      for (const kind of target.kinds) {
        const at = lost?.[kind];
        if (at && at > lostAt) lostAt = at;
      }
      if (!selected.length && !lostAt) continue;
      const q = this.read(channel, target.id);
      if (lostAt && (!q.lost || q.lost < lostAt)) q.lost = lostAt;
      for (const item of selected) append(q, item);
      this.database.settings.upsert(key(channel), q, "system", nowIso());
      this.hasPending = true;
    }
    if (waiting) {
      this.database.settings.delete(waitingKey);
      this.database.settings.delete(waitingLossKey);
    }
    return true;
  }

  // The owner has seen the open failure. Losses after that open a new one.
  private acknowledge(seenAt: string) {
    return this.database.transaction(() => {
      const settings = this.settings();
      let later = false;
      for (const channel of channels) {
        const target = settings[channel];
        if (!target) continue;
        const q = this.read(channel, target.id);
        if (!q.lost) continue;
        if (q.lost > seenAt) {
          later = true;
          continue;
        }
        delete q.lost;
        this.database.settings.upsert(key(channel), q, "system", nowIso());
      }
      return later;
    });
  }

  status() {
    try {
      const settings = this.settings();
      return channels.map((channel) => {
        const target = settings[channel];
        if (!target)
          return { channel, enabled: false, failed: false, pending: 0 };
        const q = this.read(channel, target.id);
        return {
          channel,
          enabled: true,
          failed: q.failed || q.lost !== undefined,
          pending: q.pending.length,
        };
      });
    } catch {
      return channels.map((channel) => ({
        channel,
        enabled: false,
        failed: true,
        pending: 0,
      }));
    }
  }

  // Claim a single event per destination. Keep the two transitions of an
  // incident ordered, without blocking unrelated incidents during backoff.
  private async drain(channel: Channel) {
    const settings = this.settings();
    const target = settings[channel];
    if (!target) {
      if (this.database.settings.get(key(channel)))
        this.database.transaction(() => {
          if (!this.settings()[channel])
            this.database.settings.delete(key(channel));
        });
      return;
    }
    const claimed = this.database.transaction(() => {
      if (this.settings()[channel]?.id !== target.id) return;
      const q = this.read(channel, target.id);
      const count = q.pending.length;
      q.pending = q.pending.filter(
        (item) => item.kind === "test" || target.kinds.includes(item.kind),
      );
      let changed = q.pending.length !== count;
      if (target.test && q.test !== target.test && q.pending.length < limit) {
        q.test = target.test;
        append(q, {
          id: target.test,
          kind: "test",
          state: "test",
          time: nowIso(),
          severity: "info",
        });
        changed = true;
      }
      const now = Date.now();
      // A process may have stopped during its final attempt.
      q.pending = q.pending.filter((item) => {
        if (item.attempt <= retryMs.length || item.due > now) return true;
        changed = true;
        q.lost = nowIso();
        return false;
      });
      const next = q.pending.find(
        (item, index, list) =>
          item.due <= now &&
          (item.state !== "resolved" ||
            !list.slice(0, index).some((other) => other.id === item.id)),
      );
      if (next) {
        next.lease = randomUUID();
        next.due = now + 60_000;
        next.attempt++;
        changed = true;
      }
      if (changed)
        this.database.settings.upsert(key(channel), q, "system", nowIso());
      return next;
    });
    if (!claimed) return;
    const started = nowIso();
    let ok = false;
    try {
      const current = this.settings()[channel];
      if (
        current?.id !== target.id ||
        (claimed.kind !== "test" && !current.kinds.includes(claimed.kind))
      )
        return;
      await this.transmit(
        settings,
        channel,
        eventSchema.parse(claimed),
        this.origin,
        storedBrand(this.database).name,
      );
      ok = true;
    } catch {
      // Network errors may include credentials, endpoints or SMTP replies.
    }
    this.database.transaction(() => {
      const q = this.read(channel, target.id);
      const item = q.pending.find((item) => item.lease === claimed.lease);
      if (!item) return;
      const pause = retryMs[item.attempt - 1];
      if (ok || pause === undefined)
        q.pending.splice(q.pending.indexOf(item), 1);
      else {
        delete item.lease;
        item.due = Date.now() + pause;
      }
      q.failed = q.pending.some((job) => job.attempt > 0);
      if (!ok && pause === undefined) q.lost = nowIso();
      if (ok && claimed.kind === "test" && q.lost && q.lost <= started)
        delete q.lost;
      this.database.settings.upsert(key(channel), q, "system", nowIso());
    });
  }

  busyUntil() {
    return this.hasPending || this.inFlight ? Date.now() + 60_000 : 0;
  }

  async tick() {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      if (this.database.settings.get(waitingKey))
        this.database.transaction(() => this.route(this.waiting()));
      const results = await Promise.allSettled(
        channels.map((channel) => this.drain(channel)),
      );
      const seenAt = this.store.open("delivery_failed")?.seenAt;
      if (seenAt && !results.some((r) => r.status === "rejected")) {
        if (this.acknowledge(seenAt))
          this.store.observe(this.store.beginPoll(), {
            delivery_failed: false,
          });
      }
      const status = this.status();
      this.hasPending = status.some((s) => s.pending > 0);
      const failed =
        results.some((r) => r.status === "rejected") ||
        status.some((s) => s.failed);
      if (this.store.hasOpen("delivery_failed") !== failed)
        this.store.observe(this.store.beginPoll(), { delivery_failed: failed });
    } catch {
      console.warn("Could not update notification delivery status.");
    } finally {
      this.inFlight = false;
    }
  }
}
