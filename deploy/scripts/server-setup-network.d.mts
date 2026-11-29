import type { ServerIngressReview } from "../../packages/server-setup-core/src/index.mjs";
export function ingressListenerChanged(
  before: ServerIngressReview,
  after: ServerIngressReview,
): boolean;
export function assertServerSetupSockets(
  output: string,
  ingress: ServerIngressReview,
  options?: {
    fresh?: boolean;
    requireInternal?: boolean;
    checkIngressPort?: boolean;
    stoppingIngressCgroup?: string;
    lanBackend?: { allowMissing?: boolean; managedCgroup?: string };
  },
): void;
