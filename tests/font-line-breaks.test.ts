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
  expect(admin.fontRemovalRetry).toContain("再確認");
  expect(admin.fontExclusion).toContain("ファイル");
  expect(admin.fontRunRecord).toContain("その書庫");
  for (const [text, part] of [
    [app.fontPersonalUpdates, "自分で追加したフォントは"],
    [admin.fontWeeklyOwners, "一般利用者が所有するフォントは"],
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
