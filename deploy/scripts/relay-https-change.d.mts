import type {
  AuthenticationChangeHost,
  AuthenticationChangeStore,
} from "./authentication-change.mjs";
import type { SetupAuditEntry } from "./server-setup-audit.mjs";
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
interface RelayResponse {
  status: number;
  headers: Record<string, string | undefined>;
  body: string;
}
export interface RelayHost extends AuthenticationChangeHost {
  instance?: typeof import("../../apps/public-mcp-agent/src/instance.js");
  relayDirectory?: string;
  readRelay?(
    url: URL,
    signal: AbortSignal,
  ): RelayResponse | Promise<RelayResponse>;
  verifyRelay?(id: string, enabled: boolean): void | Promise<void>;
  relayAudit?(entry: SetupAuditEntry): string | Promise<string>;
}
export function relayOperation(
  store: AuthenticationChangeStore,
  host: RelayHost,
  input: RelayInput,
  release: string,
): Promise<RelayResult>;
