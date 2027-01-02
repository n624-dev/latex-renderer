import { expect, it } from "vitest";
import { screens, useScreenFixture } from "../helpers/browser-screens.js";

const open = useScreenFixture();

it.each([
  ["ja", "Asia/Seoul", "日時はKST (GMT+9)"],
  ["ko", "Asia/Tokyo", "시간대 JST (GMT+9)"],
  ["ja", "Asia/Jayapura", "日時はGMT+9"],
  ["ko", "Etc/GMT-9", "시간대 GMT+9"],
  ["en", "America/New_York", "Times in ① EST (GMT-5), ② EDT (GMT-4)"],
] as const)(
  "uses the browser zone on the %s approval page and dialog in %s",
  async (locale, zone, label) => {
    const { page, origin, errors } = await open(
      screens["admin: approve"]?.answers,
      locale,
      zone,
    );
    try {
      await page.goto(origin + "/admin/users/?locale=" + locale);
      await page.locator("[data-review]").click();
      const dialog = page.locator("dialog[open]");
      await dialog.locator("time").waitFor();
      expect(await page.locator("#admin-title + .tz").allInnerTexts()).toEqual([
        label,
      ]);
      expect(await dialog.locator(".tz").allInnerTexts()).toEqual([label]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
);
