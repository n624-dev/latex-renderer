import type { runServerSetupChild } from "./server-setup-child.mjs";
import type { ServerSetupReview } from "../../packages/server-setup-core/src/index.mjs";
export function applySetupOperation(
  scope: "initial" | "ingress" | "existing",
  candidate: ServerSetupReview,
  credentials: unknown,
  confirm: (review: unknown) => void | Promise<void>,
  release: string,
): Promise<{ installed?: boolean; unchanged?: boolean }>;
export function recoverSetupOperation(): Promise<{
  recovered: boolean;
  committed?: boolean;
  awaitingCredentials?: boolean;
}>;
export function provisionSetupOwner(
  release: string,
  request: { ownerId: string } & (
    | { method: "password"; password: string; loginName: string }
    | { method: "oidc" | "cloudflare-access"; subject: string }
  ),
  issuer: string,
  options?: {
    runChild?: typeof runServerSetupChild;
    databasePath?: string;
    pepperPath?: string;
  },
): Promise<void>;
