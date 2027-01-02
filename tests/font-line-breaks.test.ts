import { expect, it } from "vitest";
import { displayLocales } from "@latex-renderer/shared/locale";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";
import { appCatalog } from "../apps/admin-web/src/app-messages.js";
import { fontPhraseHtml } from "../apps/admin-web/src/font-transfer-messages.js";
import { escape } from "../apps/admin-web/src/browser/html.js";

it.each(displayLocales)(
  "preserves the complete font notices in %s",
  (locale) => {
    const admin = adminCatalog(locale);
    const app = appCatalog(locale);
    for (const text of [
      admin.fontWeeklyOwners,
      app.fontPersonalUpdates,
      admin.fontRemovalRetry,
      admin.fontLease,
      admin.fontOtherUpdates,
      app.fontEmbedWhole,
      app.fontEmbedPreview,
      app.fontEmbedBitmap,
      app.storageUsed,
    ]) {
      const html = fontPhraseHtml(text);
      expect(
        html
          .replaceAll('<span class="font-sentence">', "")
          .replaceAll("</span>", ""),
      ).toBe(escape(text));
      if (locale !== "ja") expect(html).toBe(escape(text));
    }
  },
);

it("keeps Japanese words, history endings and quota values together", () => {
  const admin = adminCatalog("ja");
  const app = appCatalog("ja");
  expect(app.fontPersonalUpdates).toBe(
    "自分で追加したフォントは自動更新されません。",
  );
  expect(admin.fontWeeklyOwners).toBe(
    "一般の利用者が追加したフォントは自動更新されません。",
  );
  expect(admin.shareFonts).toBe("フォントを全員と共有する（管理者のみ）");
  expect(app.fontPostScript).toBe("PostScript名");
  for (const label of [
    admin.fontRetired,
    admin.fontRetained,
    admin.fontCollection,
    admin.fontRemovalRetry,
    app.fontChoose,
    app.fontPins,
  ]) {
    expect(label).toContain("バージョン");
    expect(label).not.toMatch(/古い版|この版|旧バージョン/);
  }
  expect(admin.fontRemovalRetry).toContain("再確認");
  expect(admin.fontExclusion).toContain("ファイル");
  expect(admin.fontRunRecord).toContain("その書庫");
  for (const [text, part] of [
    [app.fontPersonalUpdates, "自分で追加したフォントは"],
    [admin.fontWeeklyOwners, "一般の利用者が追加したフォントは"],
    [admin.fontLease, "バックアップが使用中のファイルを"],
    [admin.fontOtherUpdates, "フォントの更新履歴"],
    [app.fontEmbedWhole, "フォントファイル"],
    [app.fontEmbedPreview, "表示と印刷に限られます。"],
    [app.fontEmbedBitmap, "ビットマップだけです。"],
    [
      app.storageUsed.replace("{used}", "120 MiB").replace("{limit}", "1 GiB"),
      "120 MiB / 1 GiB を使用中",
    ],
  ] as const)
    expect(fontPhraseHtml(text)).toContain(
      `<span class="font-sentence">${part}</span>`,
    );
  expect(fontPhraseHtml("フォントは<img>")).toContain("&lt;img&gt;");
});
