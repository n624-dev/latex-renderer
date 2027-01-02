import { AsyncLocalStorage } from "node:async_hooks";
import {
  standardName,
  validServerName,
  type Brand,
} from "@latex-renderer/shared";
import type { WebConfig } from "./config.js";

export const brandContext = new AsyncLocalStorage<Brand>();
export const currentBrand = (): Brand =>
  brandContext.getStore() ?? { name: standardName };

export async function loadBrand(config: WebConfig): Promise<Brand> {
  try {
    const response = await fetch(
      new URL("/auth/branding", config.renderingHealthUrl),
      {
        redirect: "error",
        signal: AbortSignal.timeout(config.statusProbeTimeoutMs),
      },
    );
    if (response.ok) {
      const { name, icon, touch } = (await response.json()) as Record<
        string,
        unknown
      >;
      const safe = (url: unknown): url is string =>
        typeof url === "string" &&
        /^\/auth\/branding\/[a-f0-9]{64}\.png$/.test(url);
      if (validServerName(name))
        return safe(icon) && safe(touch) ? { name, icon, touch } : { name };
    }
  } catch {
    // Keep login and recovery reachable while the admin service restarts.
  }
  return { name: standardName };
}
