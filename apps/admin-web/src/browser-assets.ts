import { readFileSync } from "node:fs";
import type { AdminBrowserPage, AppBrowserPage } from "./browser-pages.js";

type LocalizedBrowserAsset =
  "admin" | "app" | `admin-${AdminBrowserPage}` | `app-${AppBrowserPage}`;
type BrowserAsset = LocalizedBrowserAsset | "admin-render" | "login" | "site";

const scripts = new Map<BrowserAsset, string>();
const catalogs = new Map<LocalizedBrowserAsset, ReadonlySet<string>>();

export function readBrowserAsset(name: BrowserAsset): string {
  const cached = scripts.get(name);
  if (cached !== undefined) return cached;
  const path = new URL(`../dist/browser-assets/${name}.js`, import.meta.url);
  const script = readFileSync(path, "utf8");
  scripts.set(name, script);
  return script;
}

export function browserMessages(
  name: LocalizedBrowserAsset,
  catalog: Readonly<Record<string, string>>,
): Record<string, string> {
  let keys = catalogs.get(name);
  if (keys === undefined) {
    const path = new URL(
      `../dist/browser-assets/${name}.messages.json`,
      import.meta.url,
    );
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (
      !Array.isArray(value) ||
      !value.every((key): key is string => typeof key === "string")
    )
      throw new Error(`Invalid message keys for ${name}`);
    keys = new Set(value);
    catalogs.set(name, keys);
  }
  return Object.fromEntries(
    Object.entries(catalog).filter(([key]) => keys.has(key)),
  );
}
