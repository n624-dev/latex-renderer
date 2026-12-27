import type {
  AuthenticationChangeHost,
  AuthenticationChangeStore,
} from "./authentication-change.mjs";
export interface RelayInput {
  action: string;
  approval?: string;
}
export interface RelayResult {
  offline?: boolean;
  error?: string;
  enabled?: boolean;
  issue?: string | null;
  reachable?: boolean;
  origin?: string | null;
  action?: string;
  units?: string[];
  createIdentity?: boolean;
  approval?: string;
}
export interface RelayHost extends AuthenticationChangeHost {
  instance: typeof import("../../apps/public-mcp-agent/src/instance.js");
  relayDirectory: string;
  readRelay(
    url: URL,
    signal: AbortSignal,
  ): Promise<{
    status: number;
    headers: Record<string, string | undefined>;
    body: string;
  }>;
  verifyRelay(id: string, enabled: boolean): void;
  relayAudit(entry: unknown): string;
}
export function relayOperation(
  store: AuthenticationChangeStore,
  host: RelayHost,
  input: RelayInput,
  release: string,
): Promise<RelayResult>;
