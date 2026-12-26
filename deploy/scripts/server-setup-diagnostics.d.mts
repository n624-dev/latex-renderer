import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
import type { readHostResources } from "./host-resources.mjs";

export interface SetupDiagnostics {
  services: { service: string; state: string }[];
  ownerReady: boolean | null;
  credentials: { id: string; ready: boolean | null }[] | null;
  warnings: ({ code: string } & Record<string, unknown>)[] | null;
  cloudflareExternalSteps: string[];
}
export function readSetupDiagnostics(sources: {
  readHost: () => Promise<{
    current: ServerSetupReview;
    overrides: Record<string, number | null>;
    configuredEnvironment: string[];
  }>;
  ownerReady: (review: ServerSetupReview) => boolean;
  run?: (...args: string[]) => string;
  stat?: (path: string) => Promise<{ isFile(): boolean; size: number }>;
  readResources?: typeof readHostResources;
}): Promise<SetupDiagnostics | null>;
