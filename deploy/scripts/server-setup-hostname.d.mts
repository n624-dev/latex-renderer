import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";

export type HostnameStatus =
  | { status: "unsupported" | "other" | "recover" }
  | {
      status: "unavailable";
      unproven: boolean;
      evidence:
        | "publicUrl"
        | "hostnameRecord"
        | "hostnameMachine"
        | "hostSource"
        | "nginx"
        | "localRecovery"
        | "signInMethod";
    }
  | { status: "unproven" | "review"; record: boolean };

export function setupHostname(
  review: ServerSetupReview,
  recovery: unknown,
): Promise<HostnameStatus>;
export function requireWebRecovery(): Promise<void>;
