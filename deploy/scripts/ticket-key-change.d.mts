import type {
  AuthenticationChangeHost,
  AuthenticationChangeStore,
} from "./authentication-change.mjs";
export interface TicketRequest {
  action: string;
  reason?: string;
  kid?: string;
  approval?: string;
}
export interface TicketResult {
  activeKid?: string;
  previousKid?: string;
  action?: string;
  reason?: string;
  units?: readonly string[];
  kid?: string;
  approval?: string;
  error?: string;
  verification?: {
    kid: string;
    removable: boolean;
    removeAfter: string | null;
    revokedUntil: string | null;
  }[];
}
export function probeTicket(
  keys: { read(name: string): Promise<Buffer> },
  kid: string,
  service: typeof import("@latex-renderer/ticket").TicketService,
): Promise<void>;
export const ticketUnits: readonly [string, string, string];
export function ticketOperation(
  store: AuthenticationChangeStore,
  host: AuthenticationChangeHost,
  input: TicketRequest,
  release: string,
): Promise<TicketResult>;
