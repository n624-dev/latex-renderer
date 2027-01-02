import { publicIcons } from "../../apps/admin-web/src/assets/icons.js";
import { favicon, faviconUrl } from "../../apps/admin-web/src/favicon.js";
import type { Page } from "playwright";
import { webFontAsset } from "../../apps/admin-web/src/assets/font-assets.js";

export async function routeWebFonts(page: Page, origin: string): Promise<void> {
  await page.route(origin + faviconUrl, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: favicon }),
  );
  for (const asset of publicIcons)
    await page.route(origin + "/" + asset.path, (route) =>
      route.fulfill({ contentType: asset.type, body: asset.content }),
    );
  const prefix = "/assets/fonts/";
  await page.route(
    (url) => url.origin === origin && url.pathname.startsWith(prefix),
    async (route) => {
      const name = new URL(route.request().url()).pathname.slice(prefix.length);
      const asset = await webFontAsset(name);
      if (!asset) {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: asset.status,
        headers: Object.fromEntries(asset.headers),
        body: Buffer.from(await asset.arrayBuffer()),
      });
    },
  );
}
