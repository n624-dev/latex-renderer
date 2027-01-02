import { expect, it, vi } from "vitest";
import { localizedDiagnostic } from "@latex-renderer/shared/diagnostic-locale";
import { displayLocales } from "@latex-renderer/shared/locale";
import { appCatalog, appLabels } from "../apps/admin-web/src/app-messages.js";
import {
  licenseLabel,
  readFamilies,
  sourceName,
} from "../apps/admin-web/src/browser/font-families.js";
import { fontTransferMessages } from "../apps/admin-web/src/font-transfer-messages.js";
import {
  fontRequestBudget,
  MiB,
} from "../packages/renderer-core/src/font-fetch-transport.js";
import {
  fetchFailure,
  queueFontTransfer,
} from "../packages/renderer-core/src/font-https.js";

it.each(["shared", "private"] as const)(
  "hides a legacy-only source list for %s while keeping its display name",
  (scope) => {
    const data = {
      local: true,
      providers: ["debian-main"],
      items: [],
      nextCursor: null,
    };
    expect(readFamilies(data, scope)).toEqual({ ...data, providers: [] });
    expect(sourceName("debian-main")).toBe("Debian");
  },
);

it.each([
  ["OFL", "SIL Open Font License 1.1"],
  ["OFL-1.1", "SIL Open Font License 1.1"],
  ["Apache-2.0", "Apache License 2.0"],
  ["UFL", "Ubuntu Font Licence 1.0"],
  ["Custom 1.0", "Custom 1.0"],
])("displays the licence name for %s", (input, expected) => {
  expect(licenseLabel(input)).toBe(expected);
});

it("charges metadata and every file against the same 100 MiB", () => {
  const budget = fontRequestBudget();
  budget.start(MiB);
  budget.receive(MiB);
  for (let i = 0; i < 3; i++) {
    budget.start(32 * MiB, 32 * MiB);
    budget.receive(32 * MiB);
  }
  expect(() => budget.start(4 * MiB, 3 * MiB + 1)).toThrow(/large/);
  expect(budget.start(4 * MiB)).toBe(3 * MiB);
  budget.receive(3 * MiB);
  expect(() => budget.receive(1)).toThrow(/large/);
  expect(() => budget.start(1)).toThrow(/large/);
});

it("bounds the waiting list and drops expired additions before releasing the slot", async () => {
  vi.useFakeTimers();
  try {
    const { signal } = new AbortController();
    const release = await queueFontTransfer(signal);
    const pending = Array.from({ length: 8 }, () => queueFontTransfer(signal));
    const settled = Promise.allSettled(pending);
    expect(() => queueFontTransfer(signal)).toThrow(/busy/);
    vi.advanceTimersByTime(300000);
    release();
    for (const item of await settled)
      expect(item).toMatchObject({
        status: "rejected",
        reason: { code: "FONT_FETCH_BUSY" },
      });
    const finish = await queueFontTransfer(signal);
    finish();
  } finally {
    vi.useRealTimers();
  }
});

it.each(displayLocales)(
  "has distinct status, failure and collision messages in %s",
  (locale) => {
    const messages = fontTransferMessages(appLabels(locale));
    const catalog = appCatalog(locale);
    const conditions = [
      catalog.fontInUse,
      catalog.fontAutoOn,
      catalog.fontAutoOff,
      catalog.fontNotApplicable,
      catalog.fontManual,
      catalog.fontNoPermission,
      catalog.fontUpdatesDisabled,
      catalog.fontUpdatesUnavailable,
      catalog.fontCheckFailed,
      catalog.fontPrepareFailed,
      catalog.fontStopped,
      catalog.fontCancelledUpdate,
      catalog.fontFetchDenied,
      catalog.fontShareAccess,
      catalog.fontShareAllowed,
      catalog.fontShareDenied,
      catalog.fontShareUnknown,
      catalog.fontRights,
      catalog.fontEmbedRestricted,
      catalog.fontEmbedPreview,
      catalog.fontEmbedEdit,
      catalog.fontEmbedWhole,
      catalog.fontEmbedBitmap,
    ];
    expect(new Set(conditions).size).toBe(conditions.length);
    for (const condition of conditions) expect(condition.trim()).not.toBe("");
    if (locale === "ja")
      expect(catalog.fontCheckFailed).toBe(
        `検査に失敗しました。${catalog.fontProvider}と${catalog.fontVersion}を確認してください。`,
      );
    expect(new Set(Object.values(messages)).size).toBe(8);
    expect(messages.FONT_FILENAME_CONFLICT).not.toMatch(
      /\.(?:ttc|otc|ttf|otf)/i,
    );
    if (locale !== "en")
      expect(messages.FONT_FILENAME_CONFLICT).not.toBe(
        fontTransferMessages(appLabels("en")).FONT_FILENAME_CONFLICT,
      );
    const english = fontTransferMessages(appLabels("en"));
    expect(localizedDiagnostic(english.FONT_FILENAME_CONFLICT, locale)).toBe(
      messages.FONT_FILENAME_CONFLICT,
    );
    if (locale !== "en")
      for (const code of [
        "FONT_FETCH_CONNECTION",
        "FONT_FETCH_BUSY",
        "FONT_FETCH_MISSING",
        "FONT_FETCH_SIZE",
        "FONT_FETCH_UNSAFE",
        "FONT_FETCH_DENIED",
      ] as const)
        expect(localizedDiagnostic(fetchFailure(code).message, locale)).toBe(
          messages[code],
        );
    for (const message of Object.values(messages)) {
      expect(message.trim()).not.toBe("");
      expect(message).not.toMatch(/https?:|FONT_|Retry-After/i);
    }
  },
);
