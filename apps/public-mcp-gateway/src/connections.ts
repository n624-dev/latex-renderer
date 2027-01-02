import {
  isRendererMcpScope,
  hasMcpBase,
  type RendererMcpScope,
} from "@latex-renderer/contracts";
import type { ApprovedPairing } from "./agent-pairing.js";
import type { ConsentProof } from "./oauth-tokens.js";

export interface HttpsRevocation {
  id: string;
  authorizationId: string;
  mcpUrl: string;
  envelope: string;
  generation: number;
}

export type SwitchTarget =
  | ({ kind: "agent"; proof: ConsentProof } & ApprovedPairing)
  | {
      kind: "https";
      id: string;
      instance: InstanceIdentity;
      localProfileId: string;
      displayName?: string;
      localGrantId: string;
      scopes: readonly RendererMcpScope[];
      contactedAt: number;
    };

export interface InstanceIdentity {
  id: string;
  publicKey: string;
}

export interface ConnectionProfile {
  id: string;
  instanceId: string;
  localProfileId: string;
  displayName: string | null;
}

export type TransportEndpoint =
  { kind: "https"; mcpUrl: string } | { kind: "agent"; publicKey: string };

export interface ConnectionTransport {
  id: string;
  instanceId: string;
  endpoint: TransportEndpoint;
  disabledAt: number | null;
  lastContactAt: number | null;
  httpsMaintenance: boolean;
}

export interface ConnectionAuthorization {
  id: string;
  /** Public OAuth client ID recorded at code issuance. Never forward to the Renderer. */
  clientId: string | null;
  profileId: string;
  instanceId: string;
  transportId: string;
  localGrantId: string;
  scopes: readonly RendererMcpScope[];
  expiresAt: number;
  reauthRequired: boolean;
  revokedAt: number | null;
}

export type NewAuthorization = Pick<
  ConnectionAuthorization,
  "profileId" | "transportId" | "localGrantId" | "scopes" | "expiresAt"
>;

// Switching can narrow an existing grant but cannot detach deletion
// from the base access approved with it. Preserve legacy standalone grants.
export function canSwitchScopes(
  original: readonly RendererMcpScope[],
  next: readonly RendererMcpScope[],
): boolean {
  return (
    next.length > 0 &&
    next.every((scope) => original.includes(scope)) &&
    (!next.includes("mcp:delete") || !hasMcpBase(original) || hasMcpBase(next))
  );
}

export function isActiveAuthorization(
  authorization: ConnectionAuthorization,
  now: number,
): boolean {
  return (
    authorization.revokedAt === null &&
    !authorization.reauthRequired &&
    authorization.expiresAt > now
  );
}

export function decodeStoredScopes(json: string): RendererMcpScope[] {
  const decoded: unknown = JSON.parse(json);
  if (
    !Array.isArray(decoded) ||
    decoded.length === 0 ||
    !decoded.every(
      (scope): scope is RendererMcpScope =>
        typeof scope === "string" && isRendererMcpScope(scope),
    )
  )
    throw new Error("Stored public MCP authorization scope is invalid");
  return decoded;
}

/** Store operations receive identities verified by the OAuth or pairing layer. */
export interface ConnectionStore {
  putVerifiedInstance(instance: InstanceIdentity): void;
  profileFor(
    instanceId: string,
    localProfileId: string,
    displayName?: string,
  ): ConnectionProfile;
  profile(id: string): ConnectionProfile | undefined;
  addTransport(
    instanceId: string,
    endpoint: TransportEndpoint,
  ): ConnectionTransport;
  transport(id: string): ConnectionTransport | undefined;
  rendererUrls(instanceId: string): string[];
  recordHttpsContact(id: string, now: number, maintenance?: boolean): void;
  disableTransport(id: string, now: number): boolean;
  createAuthorization(
    input: NewAuthorization,
    now: number,
    sealHttpsCredentials?: (authorizationId: string) => string,
    /** The staged revocation that these credentials no longer need. */
    stagedId?: string,
  ): ConnectionAuthorization;
  authorization(id: string): ConnectionAuthorization | undefined;
  watchFontRequest?(id: string, request: AbortController): () => void;
  authorizationClient(
    id: string,
  ): { id: string; callbackHost?: string } | undefined;
  hasBaseAccess(
    instanceId: string,
    localProfileId: string,
    now: number,
  ): boolean;
  requireAgentReauthentication(grant: ConnectionAuthorization): boolean;
  requireReauthentication(
    id: string,
    expectedHttpsGeneration?: number,
    expectedEnvelope?: string,
  ): boolean;
  reauthenticateHttps(
    input: {
      id: string;
      mcpUrl: string;
      instance: InstanceIdentity;
      localProfileId: string;
      displayName?: string;
      localGrantId: string;
      scopes: readonly RendererMcpScope[];
      envelope: string;
      /** The staged revocation that these credentials no longer need. */
      stagedId?: string;
    },
    now: number,
  ): boolean;
  matchesInstance(instance: InstanceIdentity): boolean;
  pairingRefused(id: string): boolean;
  stageHttpsRevocation(input: HttpsRevocation, due: number, now: number): void;
  dueHttpsRevocations(now: number, id?: string): HttpsRevocation[];
  refreshHttpsRevocation(item: HttpsRevocation, envelope: string): void;
  acknowledgeHttpsRevocation(id: string): void;
  switchTransport(
    current: ConnectionAuthorization,
    target: SwitchTarget,
    now: number,
  ): boolean;
  revokeAuthorization(id: string, now: number): boolean;
  disconnect(id: string, now: number, forget: boolean): boolean;
  pendingAgentRevocations(transportId: string, now: number): string[];
  acknowledgeAgentRevocation(transportId: string, grantId: string): void;
  revokeAgentGrant(
    transportId: string,
    localGrantId: string,
    now: number,
  ): boolean;
  invalidateRestoredAuthorizations(now: number): number;
  httpsCredentials(
    id: string,
    now: number,
    localGrantId?: string,
  ): { envelope: string; generation: number } | undefined;
  replaceHttpsCredentials(
    id: string,
    envelope: string,
    expectedGeneration: number,
    now: number,
    expectedEnvelope?: string,
  ): boolean;
}
