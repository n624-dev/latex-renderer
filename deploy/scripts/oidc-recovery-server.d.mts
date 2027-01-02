import type {
  createOidcRecoveryInteraction,
  recoveryEndpoint,
} from "@latex-renderer/auth";

export function createOidcRecoveryServer(
  notify: (pairing: string, cancel: () => void) => void | Promise<void>,
  fixture?: ReturnType<typeof recoveryEndpoint>,
): ReturnType<typeof createOidcRecoveryInteraction>;

export function listenForRecovery(
  endpoint: ReturnType<typeof recoveryEndpoint>,
  respond: (fields: string[]) => string,
  cancel: () => void,
  ready: () => void | Promise<void>,
): () => Promise<void>;
