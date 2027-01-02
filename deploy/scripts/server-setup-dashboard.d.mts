import type { LanHttpsAuthorityTransport } from "../lan-https/authority-client.mjs";
import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
export function setupTerms(
  provider: unknown,
  issuerId: string,
  transport?: LanHttpsAuthorityTransport,
): Promise<string>;
export function setupOverview(
  review: ServerSetupReview,
): Promise<Record<string, unknown>>;
export function setupOwners(): {
  id: string;
  name: string;
  login: string | null;
}[];
export function setupPoints(): Promise<{
  pending: { id: string | null } | null;
  points: { id: string; createdAt: number; bytes: number }[];
  bytes: number;
}>;
export function setupRelay(input: Record<string, string>): Promise<unknown>;
export { setupNotifications } from "./setup-notifications.mjs";
export function setupTickets(input: Record<string, string>): Promise<unknown>;
export function setupAction(action: string, value: string): Promise<void>;

export { setupHostname, requireWebRecovery } from "./server-setup-hostname.mjs";
