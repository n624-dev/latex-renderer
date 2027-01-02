import {
  confirmedFontPreferences,
  fontDeferralLabels,
  fontPreferencesSchema,
} from "../packages/contracts/src/font-supply.js";
import { expect, it } from "vitest";
import { displayLocales } from "@latex-renderer/shared/locale";
import {
  adminCatalog,
  createAdminMessage,
} from "../apps/admin-web/src/admin-messages.js";
import { escape } from "../apps/admin-web/src/browser/html.js";
import { fontPhraseHtml } from "../apps/admin-web/src/font-transfer-messages.js";
import {
  partitionFontHistory,
  targetContent,
  readFontUpdates,
} from "../apps/admin-web/src/browser/admin/font-updates.js";
import type { Family } from "../apps/admin-web/src/browser/font-families.js";
import { familyFixture } from "./fixtures/fonts.js";
import { fontUpdateFixture } from "./helpers/font-update-view.js";

const snapshot = fontUpdateFixture();
const target = snapshot.targets[0];
if (!target) throw new Error("Missing target fixture");
it("matches only an unambiguous owned active shared family, retaining every other history", () => {
  const first = familyFixture("shared").items[0];
  if (!first) throw new Error("Missing family");
  const item = {
    ...first,
    scope: "shared" as const,
    state: "ready" as const,
    source: target.provider,
  };
  const linked = { ...target, sharedFontId: item.id };
  const privateTarget = { ...target, id: 41 };
  const otherPage = {
    ...target,
    id: 40,
    sharedFontId: "font_" + "e".repeat(32),
  };
  const all = [linked, privateTarget, otherPage];
  expect(readFontUpdates({ ...snapshot, targets: all }).targets).toEqual(all);
  const { matched, other } = partitionFontHistory([item], all);
  expect([...matched]).toEqual([[item.id, linked]]);
  expect(other).toEqual([privateTarget, otherPage]);
  const foreign: Family = { ...item };
  delete foreign.last;
  for (const page of [
    [],
    [foreign],
    [{ ...item, source: "fontsource" }],
    [{ ...item, scope: "private" as const }],
  ])
    expect(partitionFontHistory(page, all).other).toEqual(all);
  const duplicate = [linked, { ...linked, id: 41 }];
  expect(partitionFontHistory([item], duplicate).other).toEqual(duplicate);
  expect(
    partitionFontHistory([item], [{ ...linked, activeRevision: null }]).matched
      .size,
  ).toBe(0);
  expect(() =>
    readFontUpdates({
      ...snapshot,
      targets: [{ ...linked, sharedFontId: "private/path" }],
    }),
  ).toThrow();
});
it("keeps selections outside recent history and accepts usage over the limit", () => {
  expect(readFontUpdates(snapshot)).toEqual(snapshot);
  const capacity = { usedBytes: 100, limitBytes: 90, remainingBytes: 0 };
  expect(
    readFontUpdates({ ...snapshot, capacity, targets: [], truncated: false })
      .capacity,
  ).toEqual(capacity);
});

it("rejects private fields, malformed nested records and unsupported policy changes", () => {
  for (const value of [
    null,
    { ...snapshot, readiness: "ready" },
    { ...snapshot, updateAvailability: "available" },
    {
      ...snapshot,
      effective: { ...snapshot.effective, activation: "enabled" },
    },
    { ...snapshot, capacity: { ...snapshot.capacity, remainingBytes: 7 } },
    { ...snapshot, targets: [target, target] },
    {
      ...snapshot,
      targets: [
        { ...target, configured: { ...target.configured, pin: "private" } },
      ],
    },
    {
      ...snapshot,
      targets: [
        {
          ...target,
          history: [{ ...target.history[0], managerId: "private" }],
        },
      ],
    },
    {
      ...snapshot,
      targets: [
        {
          ...target,
          history: Array.from({ length: 11 }, () => target.history[0]),
        },
      ],
    },
  ])
    expect(() => readFontUpdates(value)).toThrow();
});

it("accepts only disabled collection and complete historical checks in UTC", () => {
  const checkedAt = "2026-12-28T01:02:03.004Z";
  const read = (retirement: unknown) =>
    readFontUpdates({ ...snapshot, targets: [{ ...target, retirement }] })
      .targets[0]?.retirement;
  const empty = { collection: "disabled", lastDeferral: null };
  expect(read(empty)).toEqual(empty);
  for (const reason of [
    "legacy_writers_unknown",
    "writers_unknown",
    "upload_protection_unknown",
    "exclusion_unavailable",
    "run_record_unknown",
    "lease_unknown",
    "backup_running",
    "unknown",
  ]) {
    const value = { ...empty, lastDeferral: { reason, checkedAt } };
    expect(read(value)).toEqual(value);
  }
  const reason = "unknown";
  for (const value of [
    null,
    {},
    { collection: "disabled" },
    { lastDeferral: null },
    { ...empty, collection: "enabled" },
    { ...empty, owner: "private" },
    ...[
      { reason },
      { checkedAt },
      { reason: "private/path", checkedAt },
      { reason, checkedAt, operation: "private" },
      { reason, checkedAt: "2026-02-30T00:00:00.000Z" },
      { reason, checkedAt: "2026-01-01T00:00:00.000+00:00" },
      { reason, checkedAt: "2026-01-01T00:00:00Z" },
    ].map((lastDeferral) => ({ ...empty, lastDeferral })),
  ])
    expect(() => read(value)).toThrow();
});

it.each(displayLocales)(
  "explains every recorded deferral and the next check once in %s",
  (locale) => {
    const catalog = adminCatalog(locale);
    const view = { adminMessage: createAdminMessage(catalog), esc: escape };
    const base = { ...target, history: [], historyTruncated: false };
    const next = escape(catalog.fontRemovalRetry);
    const checkedAt = "2026-12-28T01:02:03.004Z";
    const reasons = Object.keys(
      fontDeferralLabels,
    ) as (keyof typeof fontDeferralLabels)[];
    expect(
      new Set(reasons.map((code) => catalog[fontDeferralLabels[code]])).size,
    ).toBe(8);
    for (const reason of reasons) {
      const html = targetContent(
        view,
        {
          ...base,
          retirement: {
            collection: "disabled",
            lastDeferral: { reason, checkedAt },
          },
        },
        false,
      );
      expect(html).toContain(
        `<dd>${fontPhraseHtml(catalog[fontDeferralLabels[reason]])}</dd>`,
      );
      expect(html).toContain(checkedAt);
      expect(html.split(next)).toHaveLength(2);
      expect(html).not.toContain("font-target-");
      expect(html).not.toContain(escape(catalog.versionDetails));
      expect(html).not.toContain(`>${reason}<`);
    }
    for (const item of [
      base,
      {
        ...base,
        retirement: { collection: "disabled" as const, lastDeferral: null },
      },
    ]) {
      const html = targetContent(view, item, true);
      expect(html).not.toContain(next);
      expect(html).not.toContain("font-removal");
    }
  },
);

it("accepts older successes and only marks finished retained successes as retired", () => {
  const success = target.history[1];
  const read = (fields: object) =>
    readFontUpdates({
      ...snapshot,
      targets: [{ ...target, history: [{ ...success, ...fields }] }],
    }).targets[0]?.history[0];
  expect(read({})).toEqual(success);
  expect(read({ retired: true })).toEqual({ ...success, retired: true });
  for (const change of [
    { retired: false },
    { retired: null },
    { retired: "true" },
    { status: "running" },
    { status: "failed" },
    { role: "active" },
    { role: "last_good" },
    { role: "staged" },
    { role: null },
    { finishedAt: null },
    { failure: "validation" },
    { cancellationReason: "storage_changed" },
    {
      status: "failed",
      failure: "cancelled",
      role: null,
      cancellationReason: "storage_changed",
    },
  ])
    expect(() => read({ retired: true, ...change })).toThrow();
});

it("accepts legacy cancellations and rejects inconsistent storage reasons", () => {
  const cancelled = { ...target.history[0], failure: "cancelled" };
  const read = (fields: object) =>
    readFontUpdates({
      ...snapshot,
      targets: [{ ...target, history: [{ ...cancelled, ...fields }] }],
    }).targets[0]?.history[0];
  expect(read({})).toEqual(cancelled);
  const reason = { cancellationReason: "storage_changed" };
  expect(read(reason)).toEqual({ ...cancelled, ...reason });
  for (const change of [
    { cancellationReason: "private/path" },
    { cancellationReason: null },
    { failure: "interrupted" },
    { failure: null },
    { status: "running" },
    { status: "succeeded" },
    { role: "active" },
    { finishedAt: null },
    { directoryId: "123/456" },
  ])
    expect(() => read({ ...reason, ...change })).toThrow();
});

it("checks revisions by target ID even when a new target moves an older row", () => {
  const next = fontUpdateFixture(17);
  next.targets.unshift({ ...target, id: 43, revision: 1 });
  expect(() => readFontUpdates(next, snapshot)).toThrow();
  next.targets[1] = { ...target, revision: 18 };
  expect(readFontUpdates(next, snapshot)).toEqual(next);
});

const preferences = {
  id: 42,
  expectedRevision: 18,
  enabled: false,
  normalUpdates: true,
  securityUpdates: false,
  reason: "Review",
};
const configured = {
  enabled: false,
  normalUpdates: true,
  securityUpdates: false,
  pinned: true,
};
const receipt = {
  id: 42,
  revision: 19,
  configured,
  sources: snapshot.sources,
  effective: snapshot.effective,
  fontsourcePaused: true,
};

it("accepts independent choices with a trimmed reason, rejecting extra fields and unsafe revisions", () => {
  expect(
    fontPreferencesSchema.parse({ ...preferences, reason: "  Review " }),
  ).toEqual(preferences);
  for (const fields of [
    { reason: "  " },
    { reason: "a".repeat(501) },
    { reason: undefined },
    { id: 0 },
    { expectedRevision: Number.MAX_SAFE_INTEGER },
    { userId: "other" },
    { retirement: { collection: "disabled", lastDeferral: null } },
    { cancellationReason: "storage_changed" },
    { pinned: false },
    { normalUpdates: 1 },
    { securityUpdates: undefined },
    { enabled: "off" },
  ])
    expect(
      fontPreferencesSchema.safeParse({ ...preferences, ...fields }).success,
    ).toBe(false);
});
it("only confirms the exact next revision, three choices and disabled policy", () => {
  expect(confirmedFontPreferences(receipt, preferences)).toEqual(receipt);
  for (const fields of [
    { id: 41 },
    { revision: 18 },
    { revision: 20 },
    { fontsourcePaused: 1 },
    { sources: "enabled" },
    { effective: { ...snapshot.effective, normalUpdates: "enabled" } },
    { reason: "private" },
    { retirement: { collection: "disabled", lastDeferral: null } },
    { cancellationReason: "storage_changed" },
    ...Object.keys(configured).map((key) => ({
      configured: {
        ...configured,
        [key]: key === "pinned" ? undefined : key !== "normalUpdates",
      },
    })),
  ])
    expect(
      confirmedFontPreferences({ ...receipt, ...fields }, preferences),
    ).toBeUndefined();
});
