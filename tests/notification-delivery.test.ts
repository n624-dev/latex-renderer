import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { RendererDatabase } from "@latex-renderer/database";
import { expect, it, onTestFinished, vi } from "vitest";
import { NotificationDelivery } from "../apps/admin-api/src/services/notification-delivery.js";
import { Notifications } from "../apps/admin-api/src/services/notifications.js";
import { createNotificationMonitor } from "../apps/admin-api/src/services/notification-monitor.js";
import {
  deliveryMessage,
  type DeliveryEvent,
} from "../apps/admin-api/src/services/notification-transport.js";
import type {
  AdminActor,
  AdminDependencies,
} from "../apps/admin-api/src/types.js";
import {
  changeDelivery,
  deliveryReview,
  notificationCommand,
} from "../deploy/scripts/setup-notifications.mjs";
import type {
  Channel,
  DeliverySettings,
} from "../deploy/scripts/notification-settings.mjs";
import { terminalSetupText as t } from "../deploy/scripts/setup-messages.mjs";
import { runDeliveryCui } from "../deploy/scripts/server-setup-cui.mjs";

const owner: AdminActor = {
  role: "owner",
  type: "user",
  id: "owner",
  userId: "owner",
};
const origin = "https://renderer.example.test";
const destination = {
  url: "https://hooks.example.test/private-token",
  key: "x".repeat(40),
};
const input = {
  action: "set",
  channel: "webhook",
  kinds: ["storage_low", "font_unavailable"],
  destination,
};
const smtp = {
  action: "set",
  channel: "smtp",
  kinds: ["storage_low"],
  destination: {
    host: "mail.example.test",
    port: 465,
    from: "a@example.test",
    to: "b@example.test",
  },
};
function fixture() {
  const db = new RendererDatabase(":memory:");
  db.migrate();
  onTestFinished(() => {
    db.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  let settings = changeDelivery({}, input);
  const send = vi.fn<
    (
      config: DeliverySettings,
      channel: Channel,
      event: DeliveryEvent,
    ) => Promise<void>
  >(() => Promise.resolve());
  const create = () =>
    new NotificationDelivery(db, origin, () => settings, send);
  const delivery = create();
  const store = new Notifications(db, delivery);
  return {
    db,
    delivery,
    store,
    send,
    create,
    change: (request: unknown) => {
      settings = changeDelivery(settings, request);
    },
  };
}

it("queues selected transitions with the incident, even during restart and concurrent claims", async () => {
  const { db, store, delivery, send, create } = fixture();
  const version = store.beginPoll();
  store.observe(version, {
    storage_low: true,
    update_failed: true,
    sign_in_pending: true,
  });
  store.observe(store.beginPoll(), { storage_low: true });
  store.observe(store.beginPoll(), { storage_low: false });
  store.observe(version, { storage_low: true });
  expect(send).not.toHaveBeenCalled();
  expect(delivery.busyUntil()).toBeGreaterThan(Date.now());
  expect(delivery.status()[0]).toMatchObject({ pending: 2 });
  const saved = db.settings.get("admin_delivery_webhook")?.value_json;
  expect(saved).not.toContain(destination.key);
  expect(saved).not.toContain("private-token");
  await Promise.all([delivery.tick(), create().tick()]);
  expect(send).toHaveBeenCalledTimes(1);
  await create().tick();
  await create().tick();
  expect(
    send.mock.calls.map(([, channel, event]) => [
      channel,
      event.state,
      event.kind,
    ]),
  ).toEqual([
    ["webhook", "opened", "storage_low"],
    ["webhook", "resolved", "storage_low"],
  ]);
  expect(send.mock.calls[0]?.[2].id).toBe(send.mock.calls[1]?.[2].id);
});

it("limits retries, persists backoff and keeps failures local until a successful test", async () => {
  const { store, delivery, send, change, create } = fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  send.mockRejectedValue(new Error(destination.key));
  store.observe(store.beginPoll(), { storage_low: true });
  await delivery.tick();
  expect(delivery.busyUntil()).toBeGreaterThan(Date.now());
  for (const [index, minutes] of [1, 5, 30, 120].entries()) {
    vi.setSystemTime(Date.now() + minutes * 60000 - 1);
    await create().tick();
    expect(send).toHaveBeenCalledTimes(index + 1);
    vi.setSystemTime(Date.now() + 1);
    await create().tick();
  }
  vi.setSystemTime(Date.now() + 86400000);
  await delivery.tick();
  expect(delivery.busyUntil()).toBe(0);
  expect(send).toHaveBeenCalledTimes(5);
  expect(delivery.status()[0]).toMatchObject({ failed: true, pending: 0 });
  expect(store.hasOpen("delivery_failed")).toBe(true);
  expect(store.list({ ...owner, role: "admin" }).map((i) => i.cause)).toEqual([
    "storage_low",
  ]);
  expect(JSON.stringify(store.list(owner))).not.toContain(destination.key);
  send.mockResolvedValue(undefined);
  change({ action: "test", channel: "webhook", text: "private" });
  await create().tick();
  await create().tick();
  expect(send).toHaveBeenCalledTimes(6);
  expect(send.mock.calls[5]?.[2]).toMatchObject({
    kind: "test",
    state: "test",
    severity: "info",
  });
  expect(store.hasOpen("delivery_failed")).toBe(false);
  expect(
    store.list(owner, true).filter((i) => i.cause === "delivery_failed"),
  ).toHaveLength(1);
});

it("keeps an undelivered alert visible until the owner has seen it", async () => {
  const { store, delivery, send } = fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  const failures = () =>
    store.list(owner, true).filter((i) => i.cause === "delivery_failed");
  const lose = async () => {
    send.mockRejectedValue(new Error("unreachable"));
    for (let i = 0; i < 5; i++) {
      await delivery.tick();
      vi.setSystemTime(Date.now() + 3 * 3600_000);
    }
    send.mockResolvedValue(undefined);
  };
  store.observe(store.beginPoll(), { storage_low: true });
  await lose();
  // A different alert gets through, but the first one is still lost.
  store.observe(store.beginPoll(), { font_unavailable: true });
  await delivery.tick();
  expect(send).toHaveBeenCalledTimes(6);
  expect(delivery.status()[0]).toMatchObject({ failed: true, pending: 0 });
  const [first] = failures();
  if (!first) throw new Error("Missing failure");
  expect(first.closedAt).toBeNull();
  store.markSeen(owner, first.id);
  // Losing another one after that is reported as a new failure.
  store.observe(store.beginPoll(), { font_unavailable: false });
  vi.setSystemTime(Date.now() + 1000);
  await lose();
  expect(failures().filter((i) => !i.closedAt)).toMatchObject([
    { seenAt: null },
  ]);
  expect(store.open("delivery_failed")?.id).not.toBe(first.id);
  store.markSeen(owner, String(store.open("delivery_failed")?.id));
  await delivery.tick();
  expect(store.hasOpen("delivery_failed")).toBe(false);
  expect(delivery.status()[0]).toMatchObject({ failed: false });
});

it("reports events dropped from a full queue even if a later one is sent", async () => {
  const { store, delivery, send } = fixture();
  for (let i = 0; i < 257; i++)
    store.observe(store.beginPoll(), { storage_low: i % 2 === 0 });
  expect(delivery.status()[0]).toMatchObject({ failed: true, pending: 256 });
  await delivery.tick();
  expect(send).toHaveBeenCalledTimes(1);
  expect(store.hasOpen("delivery_failed")).toBe(true);
});

it("delivers incidents recorded while the settings cannot be read", async () => {
  const { db, send } = fixture();
  let readable = false;
  const settings = changeDelivery({}, input);
  const delivery = new NotificationDelivery(
    db,
    origin,
    () => {
      if (!readable) throw new Error("unreadable");
      return settings;
    },
    send,
  );
  const store = new Notifications(db, delivery);
  store.observe(store.beginPoll(), { storage_low: true, update_failed: true });
  expect(store.hasOpen("storage_low")).toBe(true);
  await delivery.tick();
  expect(send).not.toHaveBeenCalled();
  expect(store.hasOpen("delivery_failed")).toBe(true);
  readable = true;
  store.observe(store.beginPoll(), { storage_low: false });
  await delivery.tick();
  await delivery.tick();
  expect(send.mock.calls.map(([, , e]) => [e.kind, e.state])).toEqual([
    ["storage_low", "opened"],
    ["storage_low", "resolved"],
  ]);
  expect(store.hasOpen("delivery_failed")).toBe(false);
});

function fullWaitingList() {
  const ready = fixture();
  const offline = new NotificationDelivery(
    ready.db,
    origin,
    () => {
      throw new Error("unreadable");
    },
    ready.send,
  );
  const waiting = new Notifications(ready.db, offline);
  waiting.observe(waiting.beginPoll(), { storage_low: true });
  for (let i = 0; i < 255; i++)
    waiting.observe(waiting.beginPoll(), { update_failed: i % 2 === 0 });
  return { ...ready, offline, waiting };
}

it("reports waiting overflow on restart even for a channel with no surviving events", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { db, offline, waiting, create, store, send, change } =
    fullWaitingList();
  change(smtp);
  await offline.tick();
  const outage = store.open("delivery_failed");
  if (!outage) throw new Error("Missing settings failure");
  store.markSeen(owner, outage.id);
  vi.setSystemTime(Date.now() + 1000);
  waiting.observe(waiting.beginPoll(), { font_unavailable: true });
  expect(db.settings.value("admin_delivery_waiting", [])).toHaveLength(256);

  const restarted = create();
  await restarted.tick();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[2].kind).toBe("font_unavailable");
  expect(restarted.status()).toMatchObject([
    { channel: "webhook", failed: true, pending: 0 },
    { channel: "smtp", failed: true, pending: 0 },
  ]);
  const failure = store.open("delivery_failed");
  if (!failure) throw new Error("Missing loss after acknowledgement");
  expect(failure.id).not.toBe(outage.id);
  expect(failure.seenAt).toBeNull();

  change({ action: "test", channel: "webhook" });
  await restarted.tick();
  expect(restarted.status()).toMatchObject([
    { failed: false },
    { failed: true },
  ]);
  expect(store.hasOpen("delivery_failed")).toBe(true);
  store.markSeen(owner, failure.id);
  await create().tick();
  expect(store.hasOpen("delivery_failed")).toBe(false);
  expect(restarted.status().some((channel) => channel.failed)).toBe(false);
});

it("routes waiting losses on enqueue and sends retained events before the new one", async () => {
  const { db, waiting, store, change, delivery, create, send } =
    fullWaitingList();
  change({ ...input, kinds: ["storage_low"] });
  change({ ...smtp, kinds: ["font_unavailable"] });
  // Drop storage_low, then update_failed. Only SMTP has events left to send.
  waiting.observe(waiting.beginPoll(), { update_failed: false });
  waiting.observe(waiting.beginPoll(), { font_unavailable: true });
  store.observe(store.beginPoll(), { font_unavailable: false });
  expect(db.settings.get("admin_delivery_waiting")).toBeUndefined();
  expect(db.settings.get("admin_delivery_waiting_lost")).toBeUndefined();
  expect(delivery.status()).toMatchObject([
    { channel: "webhook", failed: true, pending: 0 },
    { channel: "smtp", failed: false, pending: 2 },
  ]);
  await create().tick();
  await create().tick();
  expect(
    send.mock.calls.map(([, channel, event]) => [channel, event.state]),
  ).toEqual([
    ["smtp", "opened"],
    ["smtp", "resolved"],
  ]);
  expect(store.hasOpen("delivery_failed")).toBe(true);
});

it("does not reopen a seen loss for later drops of an unselected kind", async () => {
  const { db, offline, waiting, store, create } = fullWaitingList();
  vi.useFakeTimers({ toFake: ["Date"] });
  waiting.observe(waiting.beginPoll(), { update_failed: false });
  await offline.tick();
  const outage = store.open("delivery_failed");
  if (!outage) throw new Error("Missing settings failure");
  store.markSeen(owner, outage.id);

  for (const active of [true, false]) {
    vi.setSystemTime(Date.now() + 1000);
    waiting.observe(waiting.beginPoll(), { update_failed: active });
  }
  expect(db.settings.value("admin_delivery_waiting_lost", {})).toEqual({
    storage_low: outage.openedAt,
    update_failed: new Date().toISOString(),
  });
  await create().tick();
  expect(store.hasOpen("delivery_failed")).toBe(false);
});

it("clears the settings failure for unselected kinds and disabled channels", async () => {
  const { offline, waiting, change, create, store, send } = fullWaitingList();
  change(smtp);
  change({ action: "disable", channel: "webhook" });
  waiting.observe(waiting.beginPoll(), { font_unavailable: true });
  await offline.tick();
  change({ ...smtp, destination: undefined, kinds: ["font_unavailable"] });
  await create().tick();
  expect(send).toHaveBeenCalledTimes(1);
  expect(store.hasOpen("delivery_failed")).toBe(false);
  change(input);
  await create().tick();
  expect(store.hasOpen("delivery_failed")).toBe(false);
});

it("does not block a second channel or notification processing when a destination stalls", async () => {
  const { store, delivery, send, change, db } = fixture();
  change(smtp);
  let release = () => {};
  const hold = new Promise<void>((done) => {
    release = done;
  });
  send.mockImplementationOnce(() => hold);
  store.observe(store.beginPoll(), { storage_low: true });
  const running = delivery.tick();
  expect(delivery.busyUntil()).toBeGreaterThan(Date.now());
  expect(db.raw.isTransaction).toBe(false);
  expect(send.mock.calls.map(([, channel]) => channel)).toEqual([
    "webhook",
    "smtp",
  ]);
  store.observe(store.beginPoll(), { storage_low: false });
  expect(store.list(owner)).toEqual([]);
  release();
  await running;
  change({ action: "disable", channel: "smtp" });
  change({
    ...input,
    destination: { ...destination, url: "https://other.example.test/" },
  });
  await delivery.tick();
  expect(send).toHaveBeenCalledTimes(2);
});

it("keeps the font observation anonymous and excludes unselected types and disabled channels", async () => {
  const { db, delivery, store, change, send } = fixture();
  const deps = {
    database: db,
    storageRoot: "/",
    minFreeStorageBytes: 100,
    readFreeStorageBytes: () => 500,
    notificationDelivery: delivery,
  } as unknown as AdminDependencies;
  const recent = vi.spyOn(db.fonts, "recentUnavailable").mockReturnValue(true);
  await delivery.tick();
  expect(delivery.busyUntil()).toBe(0);
  const monitor = createNotificationMonitor(deps);
  const poll = monitor.refresh();
  expect(monitor.busyUntil()).toBeGreaterThan(Date.now());
  await poll;
  expect(monitor.busyUntil()).toBe(0);
  expect(delivery.busyUntil()).toBeGreaterThan(Date.now());
  expect(store.hasOpen("font_unavailable")).toBe(true);
  expect(
    store
      .list({ ...owner, role: "admin" })
      .some((i) => i.cause === "font_unavailable"),
  ).toBe(false);
  await delivery.tick();
  expect(send.mock.calls[0]?.[2].kind).toBe("font_unavailable");
  expect(delivery.busyUntil()).toBe(0);
  recent.mockReturnValue(false);
  await createNotificationMonitor(deps).refresh();
  expect(store.hasOpen("font_unavailable")).toBe(false);
  change({ ...input, destination: undefined, kinds: ["storage_low"] });
  await delivery.tick();
  change({ action: "disable", channel: "webhook" });
  store.observe(store.beginPoll(), { storage_low: true });
  await delivery.tick();
  expect(send).toHaveBeenCalledTimes(1);
  expect(deliveryReview({})).toMatchObject({ webhook: [], smtp: [] });
});

it("wakes a sleeping monitor with the hourly cleanup timer only for configured hosts with an active socket", () => {
  const unit = (suffix: string) =>
    readFileSync("deploy/systemd/latex-renderer-cleanup." + suffix, "utf8");
  expect(unit("timer")).toContain("OnCalendar=hourly");
  expect(unit("timer")).toContain("Persistent=true");
  expect(unit("timer")).toContain("RandomizedDelaySec=5m");
  const wake = unit("service")
    .split("\n")
    .find((line) => line.startsWith("ExecStartPre="));
  expect(wake).toContain("/etc/latex-renderer/secrets/notifications.json");
  const disabled = changeDelivery(changeDelivery({}, input), {
    action: "disable",
    channel: "webhook",
  });
  const bytes = Buffer.byteLength(JSON.stringify(disabled));
  expect(wake).toContain(`-gt ${bytes}`);
  expect(wake).toContain("is-active --quiet latex-renderer-admin-api.socket");
  expect(wake).toContain(
    "--no-block --job-mode=fail start latex-renderer-admin-api.service",
  );
});

it("polls on startup and at the hour even if already running at the scheduled wake", async () => {
  const { db, delivery, send } = fixture();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(2026, 0, 5, 10, 55));
  const free = vi.fn(() => 500);
  const monitor = createNotificationMonitor({
    database: db,
    storageRoot: "/",
    minFreeStorageBytes: 100,
    readFreeStorageBytes: free,
    notificationDelivery: delivery,
  } as unknown as AdminDependencies);
  monitor.start();
  await monitor.refresh();
  expect(free).toHaveBeenCalledTimes(1);
  free.mockReturnValue(50);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  await delivery.tick();
  expect(send.mock.calls[0]?.[2]).toMatchObject({
    kind: "storage_low",
    state: "opened",
  });
  expect(delivery.busyUntil()).toBe(0);
  monitor.stop();
  await vi.advanceTimersByTimeAsync(3600_000);
  expect(free).toHaveBeenCalledTimes(2);
});

it("uses only a fixed message schema and localized text", () => {
  const event = {
    id: randomUUID(),
    time: new Date().toISOString(),
    state: "opened",
    kind: "backup_failed",
    severity: "critical",
    name: "private",
    log: "private",
    filename: "private",
  } as const;
  const { id, time, state, kind, severity } = event;
  const result = deliveryMessage(event, origin, "ja");
  expect(result).toEqual({
    id,
    time,
    state,
    kind,
    severity,
    text: result.text,
    link: origin + "/admin/notifications/",
  });
  expect(result.text).not.toBe(deliveryMessage(event, origin, "en").text);
});

it.each(["webhook", "smtp"] as const)(
  "binds %s setup actions to the reviewed destination without disclosing its details",
  async (channel) => {
    const saved = changeDelivery(changeDelivery({}, input), smtp);
    const review = deliveryReview(saved);
    const expectedId = review.saved[channel];
    if (expectedId === null) throw new Error("Missing saved destination ID");
    expect(expectedId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}$/);
    expect(JSON.stringify(review)).not.toContain(saved[channel]?.id);
    expect(review.versions[channel]).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(review)).not.toMatch(
      /example.test|private-token|x{40}|@|:465/,
    );
    const kept = changeDelivery(saved, {
      action: "set",
      channel,
      expectedId,
      kinds: ["update_failed"],
    });
    expect(deliveryReview(kept).saved[channel]).toBe(expectedId);
    const replaced = changeDelivery(kept, channel === "smtp" ? smtp : input);
    expect(deliveryReview(replaced).saved[channel]).not.toBe(expectedId);
    for (const action of ["test", "disable", "set"])
      expect(() =>
        changeDelivery(replaced, {
          action,
          channel,
          expectedId,
          kinds: ["storage_low"],
        }),
      ).toThrow("Notification settings changed");

    const run = vi.fn(() => Promise.resolve(review));
    const print = vi.fn();
    const choice = channel === "smtp" ? "2" : "1";
    const answers = [choice, "3", ""];
    const io = { print, ask: () => Promise.resolve(answers.shift() ?? "") };
    await runDeliveryCui(run, io);
    expect(run).toHaveBeenCalledTimes(1);
    expect(print).toHaveBeenCalledWith(
      t("deliveryTestQuestion", {
        channel: channel === "smtp" ? "SMTP" : "Webhook",
      }),
    );
    expect(print).toHaveBeenCalledWith("ID: " + expectedId);
    answers.push(choice, "3", "APPLY");
    await runDeliveryCui(run, io);
    expect(run).toHaveBeenLastCalledWith({
      action: "test",
      channel,
      expectedId,
      expectedVersion: review.versions[channel],
    });
    const values = { channel: channel === "smtp" ? "SMTP" : "Webhook" };
    expect(print).toHaveBeenLastCalledWith(t("deliveryQueued", values));
    answers.push(choice, "3", "APPLY");
    run
      .mockResolvedValueOnce(review)
      .mockRejectedValueOnce(new Error("private-token"));
    await runDeliveryCui(run, io);
    expect(print).toHaveBeenLastCalledWith(t("deliveryTestUnknown", values));
    answers.push(choice, "4", "");
    await runDeliveryCui(run, io);
    expect(print).toHaveBeenCalledWith(t("deliveryClear"));
    expect(JSON.stringify(print.mock.calls)).not.toMatch(
      /example.test|private-token|x{40}/,
    );
    expect(run).toHaveBeenLastCalledWith({ action: "status" });
  },
);

it.each(["webhook", "smtp"] as const)(
  "rejects concurrent changes to reviewed %s events without invalidating the other channel",
  (channel) => {
    const other = channel === "smtp" ? "webhook" : "smtp";
    const saved = changeDelivery(changeDelivery({}, input), smtp);
    const review = deliveryReview(saved);
    const expected = {
      channel,
      expectedId: review.saved[channel],
      expectedVersion: review.versions[channel],
    };
    const edit = { ...expected, action: "set", kinds: ["backup_failed"] };
    const changed = changeDelivery(saved, edit);
    const current = deliveryReview(changed);
    expect(changed[channel]?.id).toBe(saved[channel]?.id);
    expect(current.saved).toEqual(review.saved);
    expect(current.versions[channel]).not.toBe(expected.expectedVersion);
    expect(current.versions[other]).toBe(review.versions[other]);
    const replaced = changeDelivery(saved, channel === "smtp" ? smtp : input);
    for (const concurrent of [changed, replaced]) {
      for (const request of [
        { action: "test" },
        { action: "disable" },
        { action: "set", kinds: ["storage_low"] },
        channel === "smtp" ? smtp : input,
      ])
        expect(() =>
          changeDelivery(concurrent, { ...request, ...expected }),
        ).toThrow("SETTINGS_CHANGED");
    }
    expect(changed[channel]?.kinds).toEqual(edit.kinds);
    expect(changed[channel]?.test).toBeUndefined();
    const tested = changeDelivery(changed, {
      action: "test",
      channel: other,
      expectedId: review.saved[other],
      expectedVersion: review.versions[other],
    });
    expect(tested[other]?.test).toBeTruthy();
    expect(deliveryReview(tested).versions).toEqual(current.versions);
    const fresh = changeDelivery(tested, {
      ...expected,
      action: "disable",
      expectedVersion: current.versions[channel],
    });
    expect(fresh[channel]).toBeUndefined();
    expect(fresh[other]).toEqual(tested[other]);
  },
);

it("binds first setup to an empty channel and ignores event order", () => {
  const empty = deliveryReview({});
  const create = {
    ...input,
    expectedId: null,
    expectedVersion: empty.versions.webhook,
  };
  const saved = changeDelivery({}, create);
  expect(() => changeDelivery(saved, create)).toThrow("SETTINGS_CHANGED");
  const reordered = changeDelivery(saved, {
    action: "set",
    channel: "webhook",
    kinds: input.kinds.toReversed(),
  });
  expect(deliveryReview(reordered).versions).toEqual(
    deliveryReview(saved).versions,
  );
});

it.each(["set", "test", "disable"])(
  "asks for a new terminal review when events change before %s",
  async (action) => {
    let settings = changeDelivery({}, input);
    const review = deliveryReview(settings);
    const operation =
      action === "set"
        ? ["2", "1", String(review.kinds.length + 1)]
        : [action === "test" ? "3" : "4"];
    const answers = ["1", ...operation, "APPLY"];
    const print = vi.fn();
    const run = vi.fn((request: unknown) => {
      if ((request as { action: string }).action !== "status")
        settings = changeDelivery(settings, request);
      return Promise.resolve(deliveryReview(settings));
    });
    await runDeliveryCui(run, {
      print,
      ask: () => {
        const answer = answers.shift() ?? "";
        if (answer === "APPLY")
          settings = changeDelivery(settings, {
            action: "set",
            channel: "webhook",
            kinds: ["backup_failed"],
          });
        return Promise.resolve(answer);
      },
    });
    expect(run).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action,
        channel: "webhook",
        expectedVersion: review.versions.webhook,
      }),
    );
    expect(print).toHaveBeenLastCalledWith(t("SETTINGS_CHANGED"));
    expect(settings.webhook?.kinds).toEqual(["backup_failed"]);
    expect(settings.webhook?.test).toBeUndefined();
  },
);

it("uses hidden terminal input and only reports selected kinds from the server command", async () => {
  const { send } = fixture();
  let settings: DeliverySettings = {};
  const run = (request: unknown) => {
    if ((request as { action: string }).action !== "status")
      settings = changeDelivery(settings, request);
    return Promise.resolve(deliveryReview(settings));
  };
  const print = vi.fn();
  const answers = [
    "1",
    "1",
    "1",
    String(deliveryReview({}).kinds.length + 1),
    "",
    "APPLY",
  ];
  const secrets = [destination.url, destination.key];
  const io = {
    print,
    ask: () => Promise.resolve(answers.shift() ?? ""),
    askSecret: () => Promise.resolve(secrets.shift() ?? ""),
  };
  await runDeliveryCui(run, io);
  expect(answers).toEqual([]);
  expect(secrets).toEqual([]);
  expect(settings.webhook?.kinds).toEqual(["update_failed"]);
  expect(settings.webhook?.destination).toMatchObject(destination);
  answers.push(
    "2",
    "1",
    "1",
    String(deliveryReview({}).kinds.length + 1),
    "smtp.example.test",
    "2",
    "587",
    "alerts@example.test",
    "ops@example.test",
    "APPLY",
  );
  secrets.push("private-login", "private-token");
  await runDeliveryCui(run, io);
  expect(answers).toEqual([]);
  expect(secrets).toEqual([]);
  expect(settings.smtp?.destination).toMatchObject({
    connection: "starttls",
    port: 587,
    password: "private-token",
  });
  expect(print).toHaveBeenCalledWith(t("delivery_connection") + ": STARTTLS");
  expect(print).toHaveBeenCalledWith(t("delivery_port") + ": 587");
  const out = vi.spyOn(console, "log").mockImplementation(() => {});
  const stream = Readable.from([Buffer.from(JSON.stringify(input))]);
  expect(
    await notificationCommand(["set", "webhook", "--stdin"], stream, run),
  ).toBe(0);
  expect(out).toHaveBeenCalledWith(
    JSON.stringify({ webhook: input.kinds, smtp: ["update_failed"] }),
  );
  expect(
    JSON.stringify([
      print.mock.calls,
      out.mock.calls,
      deliveryReview(settings),
    ]),
  ).not.toMatch(/private-login|private-token|example.test|x{40}/);
  expect(send).not.toHaveBeenCalled();
});
