import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  isRendererMcpScope,
  hasMcpBase,
  type RendererRelayAgentEnrollment,
} from "@latex-renderer/contracts";
import type { AgentEnrollmentStore } from "./agent-enrollment.js";
import {
  decodeStoredScopes,
  isActiveAuthorization,
  canSwitchScopes,
  type HttpsRevocation,
  type SwitchTarget,
  type ConnectionAuthorization,
  type ConnectionProfile,
  type ConnectionStore,
  type ConnectionTransport,
  type InstanceIdentity,
  type NewAuthorization,
  type TransportEndpoint,
} from "./connections.js";
import {
  agentRevocationSchema,
  assertionHostSchema,
  callbackSchema,
  switchSchema,
  connectionApplicationId,
  connectionSchema,
  connectionRetentionSchema,
  connectionSchemaVersion,
  httpsContactSchema,
  httpsMaintenanceSchema,
  isSupportedConnectionSchemaVersion,
} from "./sqlite-schema.js";
import { SqliteOAuthTokens } from "./sqlite-oauth-tokens.js";
import {
  authorizationLifetimeMs,
  type TokenExchangeStore,
} from "./oauth-tokens.js";
import {
  samePairingScopes,
  SqliteAgentPairing,
} from "./sqlite-agent-pairing.js";
import {
  ClientAssertionCapacityReached,
  dcrClientAwaitingConsent,
  dcrClientRetentionMs,
  dcrUnusedClientRetentionMs,
  expiredConnectionRetentionMs,
  type DcrClient,
  type DcrClientRegistration,
  type DcrClientStore,
} from "./oauth-clients.js";

interface ProfileRow {
  id: string;
  instance_id: string;
  local_profile_id: string;
  display_name: string | null;
}

interface TransportRow {
  id: string;
  instance_id: string;
  kind: "https" | "agent";
  mcp_url: string | null;
  agent_public_key: string | null;
  disabled_at: number | null;
  last_contact_at: number | null;
  https_maintenance: number;
}

interface AuthorizationRow {
  id: string;
  oauth_client_id: string | null;
  profile_id: string;
  instance_id: string;
  transport_id: string;
  local_grant_id: string;
  scopes: string;
  expires_at: number;
  reauth_required: number;
  revoked_at: number | null;
}

/** Live assertions kept for listed clients, and separately for all other clients. */
const maxClientAssertions = 4096;
export const maxClientAssertionsPerHost = 256;

export class SqliteConnectionStore
  implements ConnectionStore, DcrClientStore, AgentEnrollmentStore
{
  readonly #database: DatabaseSync;
  readonly #fontRequests = new Map<string, Set<AbortController>>();

  watchFontRequest(id: string, request: AbortController) {
    const requests = this.#fontRequests.get(id) ?? new Set<AbortController>();
    requests.add(request);
    this.#fontRequests.set(id, requests);
    return () => {
      requests.delete(request);
      if (!requests.size) this.#fontRequests.delete(id);
    };
  }

  #stopFontRequests(id: string) {
    for (const request of this.#fontRequests.get(id) ?? []) request.abort();
  }

  readonly oauth: TokenExchangeStore;
  readonly agentPairing: SqliteAgentPairing;

  constructor(path: string) {
    this.#database = new DatabaseSync(path, {
      enableForeignKeyConstraints: true,
    });
    try {
      // SQLite retries lock acquisition for up to five seconds per busy wait.
      this.#database.exec("PRAGMA busy_timeout=5000");
      this.#transaction(() => {
        const version = this.#database
          .prepare("PRAGMA user_version")
          .get()?.user_version;
        const kind = this.#database
          .prepare("PRAGMA application_id")
          .get()?.application_id;
        if (
          kind === connectionApplicationId &&
          isSupportedConnectionSchemaVersion(version)
        ) {
          if (version === connectionSchemaVersion) return;
          if (version === 1) this.#database.exec(agentRevocationSchema);
          if (version < 3) this.#database.exec(connectionRetentionSchema);
          if (version < 4) this.#database.exec(httpsContactSchema);
          this.#database.exec(httpsMaintenanceSchema);
          this.#database.exec(`PRAGMA user_version=${connectionSchemaVersion}`);
          return;
        }
        const empty =
          this.#database
            .prepare("SELECT 1 FROM sqlite_schema LIMIT 1")
            .get() === undefined;
        if (version !== 0 || kind !== 0 || !empty)
          throw new Error("Unsupported public MCP gateway database");
        this.#database.exec(connectionSchema);
        this.#database.exec(agentRevocationSchema);
        this.#database.exec(connectionRetentionSchema);
        this.#database.exec(httpsContactSchema);
        this.#database.exec(httpsMaintenanceSchema);
        this.#database.exec(
          `PRAGMA application_id=${connectionApplicationId}; PRAGMA user_version=${connectionSchemaVersion}`,
        );
      });
      this.#database.exec(assertionHostSchema);
      this.#database.exec(callbackSchema);
      this.#database.exec(switchSchema);
      this.#database.exec(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON",
      );
      this.agentPairing = new SqliteAgentPairing(
        this.#database,
        (operation) => this.#transaction(operation),
        (instance, profile, now) => this.hasBaseAccess(instance, profile, now),
      );
      this.oauth = new SqliteOAuthTokens(
        this.#database,
        (operation) => this.#transaction(operation),
        (id) => this.authorization(id),
        (id, now) => !!this.#disconnect(id, now),
        (proof, scopes, now) => {
          const approved = this.agentPairing.approvedGrant(proof, now);
          if (!approved || !samePairingScopes(approved.scopes, scopes))
            return undefined;
          const profile = this.#profileFor(
            approved.instanceId,
            approved.localProfileId,
          );
          return this.#createAuthorization(
            {
              profileId: profile.id,
              transportId: approved.transportId,
              localGrantId: approved.localGrantId,
              scopes: approved.scopes,
              expiresAt: now + authorizationLifetimeMs,
            },
            now,
          );
        },
      );
    } catch (error) {
      this.#database.close();
      throw error;
    }
  }

  close(): void {
    this.#database.close();
  }

  #transaction<T>(operation: () => T): T {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.#database.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.#database.isTransaction) this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  registerEnrollmentNonce(
    hash: string,
    expiresAt: number,
    now: number,
    capacity: number,
  ): boolean {
    return this.#transaction(() => {
      this.#database
        .prepare("DELETE FROM agent_enrollment_nonces WHERE expires_at <= ?")
        .run(now);
      return (
        this.#database
          .prepare(
            `
        INSERT INTO agent_enrollment_nonces (hash, expires_at)
        SELECT ?, ? WHERE (SELECT COUNT(*) FROM agent_enrollment_nonces) < ?
      `,
          )
          .run(hash, expiresAt, capacity).changes === 1
      );
    });
  }

  consumeAgentEnrollment(
    enrollment: RendererRelayAgentEnrollment,
    nonceHash: string,
    now: number,
    capacity: number,
  ): string | undefined {
    return this.#transaction(() => {
      const deleted = this.#database
        .prepare(
          `
        DELETE FROM agent_enrollment_nonces WHERE hash = ? AND expires_at > ?
      `,
        )
        .run(nonceHash, now).changes;
      if (deleted !== 1) return undefined;
      const existing = this.#database
        .prepare(
          `
        SELECT id FROM transports WHERE instance_id = ? AND agent_public_key = ? AND disabled_at IS NULL
      `,
        )
        .get(enrollment.instance.id, enrollment.agentPublicKey);
      if (typeof existing?.id === "string") {
        this.#putVerifiedInstance(enrollment.instance);
        return existing.id;
      }
      const previous = this.#database
        .prepare(
          "SELECT id FROM transports WHERE instance_id = ? AND kind = 'agent' AND disabled_at IS NULL",
        )
        .get(enrollment.instance.id);
      const limitReached = this.#database
        .prepare(
          `
        SELECT 1 WHERE (
          SELECT COUNT(*) FROM transports WHERE kind = 'agent' AND disabled_at IS NULL
        ) >= ?
      `,
        )
        .get(capacity);
      if (limitReached !== undefined && previous === undefined)
        return undefined;
      this.#putVerifiedInstance(enrollment.instance);
      const replacement = this.#addTransport(enrollment.instance.id, {
        kind: "agent",
        publicKey: enrollment.agentPublicKey,
      });
      if (typeof previous?.id === "string") {
        this.#database
          .prepare("UPDATE transports SET disabled_at = ? WHERE id = ?")
          .run(now, previous.id);
        this.#database
          .prepare(
            "UPDATE authorizations SET transport_id = ? WHERE transport_id = ? AND revoked_at IS NULL",
          )
          .run(replacement.id, previous.id);
        this.#database
          .prepare("DELETE FROM agent_pairings WHERE transport_id = ?")
          .run(previous.id);
        this.#database
          .prepare(
            "UPDATE agent_revocations SET transport_id = ? WHERE transport_id = ?",
          )
          .run(replacement.id, previous.id);
      }
      return replacement.id;
    });
  }

  putVerifiedInstance(instance: InstanceIdentity): void {
    this.#transaction(() => this.#putVerifiedInstance(instance));
  }

  #putVerifiedInstance(instance: InstanceIdentity): void {
    if (
      this.#database
        .prepare("SELECT 1 FROM transports WHERE agent_public_key = ?")
        .get(instance.publicKey)
    )
      throw new Error("An agent key cannot identify an instance");
    this.#database
      .prepare(
        `
      INSERT INTO instances (id, public_key) VALUES (?, ?)
      ON CONFLICT (id) DO NOTHING
    `,
      )
      .run(instance.id, instance.publicKey);
    const row = this.#database
      .prepare("SELECT public_key FROM instances WHERE id = ?")
      .get(instance.id);
    if (row?.public_key !== instance.publicKey)
      throw new Error("Instance identity does not match the registered key");
  }

  profileFor(
    instanceId: string,
    localProfileId: string,
    displayName?: string,
  ): ConnectionProfile {
    return this.#transaction(() =>
      this.#profileFor(instanceId, localProfileId, displayName),
    );
  }

  #profileFor(
    instanceId: string,
    localProfileId: string,
    displayName?: string,
  ): ConnectionProfile {
    this.#database
      .prepare(
        `
      INSERT INTO profiles (id, instance_id, local_profile_id, display_name)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (instance_id, local_profile_id) DO UPDATE
      SET display_name = COALESCE(excluded.display_name, profiles.display_name)
    `,
      )
      .run(newId("profile"), instanceId, localProfileId, displayName ?? null);
    const row = this.#database
      .prepare(
        `
      SELECT * FROM profiles WHERE instance_id = ? AND local_profile_id = ?
    `,
      )
      .get(instanceId, localProfileId) as unknown as ProfileRow;
    return decodeProfile(row);
  }

  profile(id: string): ConnectionProfile | undefined {
    const row = this.#database
      .prepare("SELECT * FROM profiles WHERE id = ?")
      .get(id) as unknown as ProfileRow | undefined;
    return row === undefined ? undefined : decodeProfile(row);
  }

  addTransport(
    instanceId: string,
    endpoint: TransportEndpoint,
  ): ConnectionTransport {
    return this.#transaction(() => this.#addTransport(instanceId, endpoint));
  }

  #addTransport(
    instanceId: string,
    endpoint: TransportEndpoint,
  ): ConnectionTransport {
    if (
      endpoint.kind === "agent" &&
      this.#database
        .prepare("SELECT 1 FROM instances WHERE public_key = ?")
        .get(endpoint.publicKey)
    )
      throw new Error("An instance key cannot authenticate an agent");
    const id = newId("transport");
    this.#database
      .prepare(
        `
      INSERT INTO transports (id, instance_id, kind, mcp_url, agent_public_key)
      VALUES (?, ?, ?, ?, ?)
    `,
      )
      .run(
        id,
        instanceId,
        endpoint.kind,
        endpoint.kind === "https" ? endpoint.mcpUrl : null,
        endpoint.kind === "agent" ? endpoint.publicKey : null,
      );
    return {
      id,
      instanceId,
      endpoint,
      disabledAt: null,
      lastContactAt: null,
      httpsMaintenance: false,
    };
  }

  // An installation may also have a verified HTTPS route while using an agent.
  rendererUrls(instanceId: string): string[] {
    return this.#database
      .prepare(
        "SELECT DISTINCT mcp_url FROM transports WHERE instance_id = ? AND kind = 'https'",
      )
      .all(instanceId)
      .map((row) => String(row.mcp_url));
  }

  transport(id: string): ConnectionTransport | undefined {
    const row = this.#database
      .prepare("SELECT * FROM transports WHERE id = ?")
      .get(id) as unknown as TransportRow | undefined;
    if (!row) return undefined;
    const { kind, mcp_url: mcpUrl, agent_public_key: publicKey } = row;
    if (kind === "https" ? mcpUrl === null : publicKey === null)
      throw new Error("Stored transport has no endpoint");
    return {
      id: row.id,
      instanceId: row.instance_id,
      endpoint:
        kind === "https"
          ? { kind, mcpUrl: mcpUrl as string }
          : { kind, publicKey: publicKey as string },
      disabledAt: row.disabled_at,
      lastContactAt: row.last_contact_at,
      httpsMaintenance: row.https_maintenance === 1,
    };
  }

  recordHttpsContact(id: string, now: number, maintenance?: boolean): void {
    if (maintenance === undefined) {
      this.#database
        .prepare(
          `
        UPDATE transports SET last_contact_at = ?
        WHERE id = ? AND kind = 'https' AND disabled_at IS NULL
          AND (last_contact_at IS NULL OR last_contact_at < ?)
      `,
        )
        .run(now, id, now);
      return;
    }
    this.#database
      .prepare(
        `
      UPDATE transports SET
        last_contact_at = MAX(COALESCE(last_contact_at, $now), $now),
        https_maintenance = $active, https_maintenance_observed_at = $now
      WHERE id = ? AND kind = 'https' AND disabled_at IS NULL
        AND (https_maintenance_observed_at IS NULL OR https_maintenance_observed_at <= $now)
    `,
      )
      .run({ $now: now, $active: Number(maintenance) }, id);
  }

  disableTransport(id: string, now: number): boolean {
    return (
      this.#database
        .prepare(
          `
      UPDATE transports SET disabled_at = ? WHERE id = ? AND disabled_at IS NULL
    `,
        )
        .run(now, id).changes === 1
    );
  }

  createAuthorization(
    input: NewAuthorization,
    now: number,
    sealHttpsCredentials?: (authorizationId: string) => string,
    stagedId?: string,
  ): ConnectionAuthorization {
    return this.#transaction(() => {
      if (
        stagedId !== undefined &&
        !this.#releaseHttpsRevocation(stagedId, now)
      )
        throw new Error("The HTTPS approval is no longer available");
      return this.#createAuthorization(input, now, sealHttpsCredentials);
    });
  }

  #createAuthorization(
    input: NewAuthorization,
    now: number,
    sealHttpsCredentials?: (authorizationId: string) => string,
  ): ConnectionAuthorization {
    const scopes = [...new Set(input.scopes)];
    if (
      !scopes.length ||
      !scopes.every(isRendererMcpScope) ||
      !Number.isSafeInteger(input.expiresAt) ||
      input.expiresAt <= now
    )
      throw new Error("Invalid public MCP authorization scope or expiration");
    const profile = this.profile(input.profileId);
    const transport = this.transport(input.transportId);
    if (
      !profile ||
      !transport ||
      transport.disabledAt !== null ||
      profile.instanceId !== transport.instanceId
    )
      throw new Error(
        "Authorization does not match an enabled transport for the profile",
      );
    if (
      (transport.endpoint.kind === "https") !==
      (sealHttpsCredentials !== undefined)
    )
      throw new Error(
        "HTTPS credentials are only stored for HTTPS authorizations",
      );
    if (
      scopes.includes("mcp:delete") &&
      // Base and deletion are committed atomically for the same profile.
      // Keep prior base grants valid for older deletion-only connections.
      !hasMcpBase(scopes) &&
      !this.hasBaseAccess(profile.instanceId, profile.localProfileId, now)
    )
      throw new Error(
        "Connect with read or render access before approving deletion",
      );
    const id = newId("authorization");
    this.#database
      .prepare(
        `
      INSERT INTO authorizations (id, instance_id, profile_id, transport_id, local_grant_id, scopes, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(
        id,
        profile.instanceId,
        input.profileId,
        input.transportId,
        input.localGrantId,
        JSON.stringify(scopes),
        input.expiresAt,
      );
    if (sealHttpsCredentials !== undefined) {
      this.#database
        .prepare(
          `
        INSERT INTO https_credentials (authorization_id, envelope, generation) VALUES (?, ?, 1)
      `,
        )
        .run(id, sealHttpsCredentials(id));
    }
    return {
      ...input,
      id,
      instanceId: profile.instanceId,
      scopes,
      clientId: null,
      reauthRequired: false,
      revokedAt: null,
    };
  }

  hasBaseAccess(
    instanceId: string,
    localProfileId: string,
    now: number,
  ): boolean {
    return (
      this.#database
        .prepare(
          `
      SELECT 1 FROM authorizations a
      JOIN profiles p ON p.id = a.profile_id
      JOIN transports t ON t.id = a.transport_id
      WHERE a.instance_id = ? AND p.local_profile_id = ? AND a.expires_at > ?
        AND a.revoked_at IS NULL AND a.reauth_required = 0 AND t.disabled_at IS NULL
        AND EXISTS (SELECT 1 FROM json_each(a.scopes) WHERE value IN ('mcp:read', 'mcp:render'))
      LIMIT 1
    `,
        )
        .get(instanceId, localProfileId, now) !== undefined
    );
  }

  authorizationClient(id: string) {
    const row = this.#database
      .prepare(
        `SELECT oauth_client_id, host FROM authorizations
         LEFT JOIN authorization_callbacks ON authorization_id = id WHERE id = ?`,
      )
      .get(id);
    if (typeof row?.oauth_client_id !== "string") return undefined;
    return {
      id: row.oauth_client_id,
      ...(typeof row.host === "string" ? { callbackHost: row.host } : {}),
    };
  }

  authorization(id: string): ConnectionAuthorization | undefined {
    const row = this.#database
      .prepare("SELECT * FROM authorizations WHERE id = ?")
      .get(id) as unknown as AuthorizationRow | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      instanceId: row.instance_id,
      profileId: row.profile_id,
      transportId: row.transport_id,
      localGrantId: row.local_grant_id,
      scopes: decodeStoredScopes(row.scopes),
      expiresAt: row.expires_at,
      clientId: row.oauth_client_id,
      reauthRequired: row.reauth_required === 1,
      revokedAt: row.revoked_at,
    };
  }

  requireAgentReauthentication(grant: ConnectionAuthorization): boolean {
    return (
      this.#database
        .prepare(
          `
      UPDATE authorizations SET reauth_required = 1
      WHERE id = ? AND transport_id = ? AND local_grant_id = ?
        AND revoked_at IS NULL AND reauth_required = 0
    `,
        )
        .run(grant.id, grant.transportId, grant.localGrantId).changes === 1
    );
  }

  requireReauthentication(
    id: string,
    expectedHttpsGeneration?: number,
    expectedEnvelope?: string,
  ): boolean {
    return (
      this.#database
        .prepare(
          `
      UPDATE authorizations SET reauth_required = 1
      WHERE id = ? AND revoked_at IS NULL AND reauth_required = 0
        AND (? IS NULL OR EXISTS (
          SELECT 1 FROM https_credentials
          WHERE authorization_id = authorizations.id AND generation = ? AND (? IS NULL OR envelope = ?)
        ))
    `,
        )
        .run(
          id,
          expectedHttpsGeneration ?? null,
          expectedHttpsGeneration ?? null,
          expectedEnvelope ?? null,
          expectedEnvelope ?? null,
        ).changes === 1
    );
  }

  reauthenticateHttps(
    input: Parameters<ConnectionStore["reauthenticateHttps"]>[0],
    now: number,
  ): boolean {
    return this.#transaction(() => {
      const grant = this.authorization(input.id);
      if (
        !grant?.reauthRequired ||
        grant.revokedAt !== null ||
        grant.expiresAt <= now ||
        grant.instanceId !== input.instance.id ||
        grant.scopes.length !== input.scopes.length ||
        !grant.scopes.every((scope) => input.scopes.includes(scope))
      )
        return false;
      const existing = this.#database
        .prepare(
          `
          SELECT 1 FROM https_credentials c
          JOIN authorizations a ON a.id = c.authorization_id
          JOIN profiles p ON p.id = a.profile_id
          JOIN instances i ON i.id = a.instance_id
          JOIN transports t ON t.id = a.transport_id
          WHERE a.id = ? AND p.local_profile_id = ? AND i.public_key = ?
            AND t.kind = 'https' AND t.mcp_url = ? AND t.disabled_at IS NULL
        `,
        )
        .get(
          input.id,
          input.localProfileId,
          input.instance.publicKey,
          input.mcpUrl,
        );
      if (
        !existing ||
        (input.stagedId !== undefined &&
          !this.#releaseHttpsRevocation(input.stagedId, now))
      )
        return false;
      this.#database
        .prepare(
          `
          UPDATE https_credentials SET envelope = ?, generation = generation + 1
          WHERE authorization_id = ?
        `,
        )
        .run(input.envelope, input.id);
      this.#database
        .prepare(
          "UPDATE authorizations SET local_grant_id = ?, reauth_required = 0 WHERE id = ?",
        )
        .run(input.localGrantId, input.id);
      this.#stopFontRequests(input.id);
      if (input.displayName)
        this.#profileFor(
          grant.instanceId,
          input.localProfileId,
          input.displayName,
        );
      return true;
    });
  }

  matchesInstance(instance: InstanceIdentity): boolean {
    return !!this.#database
      .prepare("SELECT 1 FROM instances WHERE id = ? AND public_key = ?")
      .get(instance.id, instance.publicKey);
  }

  pairingRefused(id: string): boolean {
    return (
      this.#database
        .prepare("SELECT refused FROM switch_pairings WHERE consent_id = ?")
        .get(id)?.refused === 1
    );
  }

  stageHttpsRevocation(input: HttpsRevocation, due: number, now: number): void {
    this.#database
      .prepare(
        `
      INSERT INTO switch_https_revocations
        (id, authorization_id, mcp_url, envelope, generation, due_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(
        input.id,
        input.authorizationId,
        input.mcpUrl,
        input.envelope,
        input.generation,
        due,
        now + authorizationLifetimeMs,
      );
  }

  dueHttpsRevocations(now: number, id?: string): HttpsRevocation[] {
    // With an explicit ID, cancellation releases the staged token immediately.
    // Move attempted deliveries behind older ones so a full batch can progress.
    return this.#database
      .prepare(
        `
      UPDATE switch_https_revocations SET due_at = $now
      WHERE id IN (
        SELECT id FROM switch_https_revocations WHERE expires_at > $now AND
          (($id IS NULL AND due_at <= $now) OR id = $id)
        ORDER BY due_at LIMIT 16
      )
      RETURNING id, authorization_id AS authorizationId, mcp_url AS mcpUrl, envelope, generation
    `,
      )
      .all({ $now: now, $id: id ?? null }) as unknown as HttpsRevocation[];
  }

  /** Once delivery is due, the credentials can no longer be used. */
  #releaseHttpsRevocation(id: string, now: number): boolean {
    return (
      this.#database
        .prepare(
          "DELETE FROM switch_https_revocations WHERE id = ? AND due_at > ?",
        )
        .run(id, now).changes === 1
    );
  }

  refreshHttpsRevocation(item: HttpsRevocation, envelope: string): void {
    this.#database
      .prepare(
        `
      UPDATE switch_https_revocations SET envelope = ?, generation = generation + 1
      WHERE id = ? AND envelope = ?
    `,
      )
      .run(envelope, item.id, item.envelope);
  }

  acknowledgeHttpsRevocation(id: string): void {
    this.#database
      .prepare("DELETE FROM switch_https_revocations WHERE id = ?")
      .run(id);
  }

  switchTransport(
    current: ConnectionAuthorization,
    target: SwitchTarget,
    now: number,
  ): boolean {
    return this.#transaction(() => {
      const db = this.#database;
      const grant = this.authorization(current.id);
      const old = this.transport(current.transportId);
      const profile = this.profile(current.profileId);
      if (
        !grant ||
        !isActiveAuthorization(grant, now) ||
        !old ||
        old.disabledAt !== null ||
        old.endpoint.kind === target.kind ||
        !profile ||
        grant.profileId !== current.profileId ||
        grant.instanceId !== current.instanceId ||
        grant.transportId !== current.transportId ||
        grant.localGrantId !== current.localGrantId ||
        !canSwitchScopes(grant.scopes, target.scopes)
      )
        return false;

      let transportId: string, localGrantId: string;
      if (target.kind === "agent") {
        const approved = this.agentPairing.approvedGrant(target.proof, now);
        const credentials = this.httpsCredentials(grant.id, now);
        if (
          !approved ||
          !credentials ||
          old.endpoint.kind !== "https" ||
          approved.transportId !== target.transportId ||
          approved.localGrantId !== target.localGrantId ||
          approved.instanceId !== grant.instanceId ||
          approved.localProfileId !== profile.localProfileId ||
          !samePairingScopes(approved.scopes, target.scopes) ||
          db
            .prepare("SELECT refused FROM switch_pairings WHERE consent_id = ?")
            .get(target.proof.id)?.refused !== 0
        )
          return false;
        ({ transportId, localGrantId } = approved);
        this.stageHttpsRevocation(
          {
            id: target.proof.id,
            authorizationId: grant.id,
            mcpUrl: old.endpoint.mcpUrl,
            ...credentials,
          },
          now,
          now,
        );
        this.acknowledgeAgentRevocation(transportId, localGrantId);
        db.prepare("DELETE FROM oauth_consents WHERE id = ?").run(
          target.proof.id,
        );
        db.prepare(
          "DELETE FROM https_credentials WHERE authorization_id = ?",
        ).run(grant.id);
      } else {
        if (
          target.instance.id !== grant.instanceId ||
          !this.matchesInstance(target.instance) ||
          target.localProfileId !== profile.localProfileId
        )
          return false;
        const staged = db
          .prepare(
            `
          DELETE FROM switch_https_revocations WHERE id = ? AND authorization_id = ? AND due_at > ?
          RETURNING mcp_url, envelope
        `,
          )
          .get(target.id, grant.id, now) as
          { mcp_url: string; envelope: string } | undefined;
        if (!staged) return false;
        transportId = this.#addTransport(grant.instanceId, {
          kind: "https",
          mcpUrl: staged.mcp_url,
        }).id;
        localGrantId = target.localGrantId;
        if (target.displayName)
          this.#profileFor(
            grant.instanceId,
            target.localProfileId,
            target.displayName,
          );
        this.recordHttpsContact(transportId, target.contactedAt);
        db.prepare("INSERT INTO https_credentials VALUES (?, ?, 1)").run(
          grant.id,
          staged.envelope,
        );
        this.#queueAgentRevocation(grant, now);
      }
      db.prepare(
        `
        UPDATE authorizations SET transport_id = ?, local_grant_id = ?, scopes = ? WHERE id = ?
      `,
      ).run(transportId, localGrantId, JSON.stringify(target.scopes), grant.id);
      this.#stopFontRequests(grant.id);
      if (old.endpoint.kind === "https")
        db.prepare(
          `DELETE FROM transports WHERE id = ?
          AND NOT EXISTS (SELECT 1 FROM authorizations WHERE transport_id = transports.id)`,
        ).run(old.id);
      return true;
    });
  }

  #queueAgentRevocation(grant: ConnectionAuthorization, now: number): void {
    // A switch can pair a fresh 30-day grant near the public deadline.
    this.#database
      .prepare("INSERT OR IGNORE INTO agent_revocations VALUES (?, ?, ?)")
      .run(
        grant.transportId,
        grant.localGrantId,
        now + authorizationLifetimeMs,
      );
  }

  revokeAuthorization(id: string, now: number): boolean {
    return this.#transaction(() => this.#revoke(id, now));
  }

  #disconnect(id: string, now: number) {
    const authorization = this.authorization(id);
    if (!authorization) return undefined;
    const transport = this.transport(authorization.transportId);
    if (transport?.endpoint.kind === "agent")
      this.#queueAgentRevocation(authorization, now);
    this.#revoke(id, now);
    return { authorization, transport };
  }

  disconnect(id: string, now: number, forget: boolean): boolean {
    return this.#transaction(() => {
      const disconnected = this.#disconnect(id, now);
      if (!disconnected) return false;
      if (!forget) return true;
      const { authorization, transport } = disconnected;
      this.#database.prepare("DELETE FROM authorizations WHERE id = ?").run(id);
      this.#database
        .prepare(
          `
        DELETE FROM profiles WHERE id = ?
        AND NOT EXISTS (SELECT 1 FROM authorizations WHERE profile_id = profiles.id)
      `,
        )
        .run(authorization.profileId);
      if (transport?.endpoint.kind === "https") {
        this.#database
          .prepare(
            `
          DELETE FROM transports WHERE id = ?
          AND NOT EXISTS (SELECT 1 FROM authorizations WHERE transport_id = transports.id)
        `,
          )
          .run(transport.id);
      }
      return true;
    });
  }

  pendingAgentRevocations(transportId: string, now: number): string[] {
    return this.#database
      .prepare(
        `
      SELECT local_grant_id FROM agent_revocations
      WHERE transport_id = ? AND expires_at > ?
        AND NOT EXISTS (
          SELECT 1 FROM agent_pairings p JOIN switch_pairings s USING (consent_id)
          WHERE p.transport_id = agent_revocations.transport_id
            AND p.local_grant_id = agent_revocations.local_grant_id AND p.expires_at > ?
        )
      ORDER BY expires_at LIMIT 16
    `,
      )
      .all(transportId, now, now)
      .flatMap((row) =>
        typeof row.local_grant_id === "string" ? [row.local_grant_id] : [],
      );
  }

  acknowledgeAgentRevocation(transportId: string, grantId: string): void {
    this.#database
      .prepare(
        "DELETE FROM agent_revocations WHERE transport_id = ? AND local_grant_id = ?",
      )
      .run(transportId, grantId);
  }

  revokeAgentGrant(
    transportId: string,
    localGrantId: string,
    now: number,
  ): boolean {
    return this.#transaction(() => {
      this.#database
        .prepare(
          "DELETE FROM agent_pairings WHERE transport_id = ? AND local_grant_id = ?",
        )
        .run(transportId, localGrantId);
      const row = this.#database
        .prepare(
          "SELECT id FROM authorizations WHERE transport_id = ? AND local_grant_id = ?",
        )
        .get(transportId, localGrantId);
      this.acknowledgeAgentRevocation(transportId, localGrantId);
      return typeof row?.id === "string" && this.#revoke(row.id, now);
    });
  }

  #revoke(id: string, now: number): boolean {
    this.#stopFontRequests(id);
    const updated =
      this.#database
        .prepare(
          `
      UPDATE authorizations SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL
    `,
        )
        .run(now, id).changes === 1;
    this.#database
      .prepare(
        `UPDATE oauth_dcr_clients SET last_authorization_end = MAX(last_authorization_end, (
          SELECT MIN(expires_at, COALESCE(revoked_at, expires_at)) FROM authorizations WHERE id = ?
        ))
        WHERE id = (SELECT oauth_client_id FROM authorizations WHERE id = ?)`,
      )
      .run(id, id);
    this.#database
      .prepare("DELETE FROM https_credentials WHERE authorization_id = ?")
      .run(id);
    this.#database
      .prepare("DELETE FROM oauth_codes WHERE authorization_id = ?")
      .run(id);
    this.#database
      .prepare("DELETE FROM oauth_families WHERE authorization_id = ?")
      .run(id);
    return updated;
  }

  invalidateRestoredAuthorizations(now: number): number {
    return this.#transaction(() => {
      const invalidated = this.#database
        .prepare(
          `
        UPDATE authorizations SET revoked_at = ? WHERE revoked_at IS NULL
      `,
        )
        .run(now).changes;
      this.#database
        .prepare(
          "UPDATE transports SET disabled_at = ? WHERE kind = 'agent' AND disabled_at IS NULL",
        )
        .run(now);
      this.#database.exec(
        "DELETE FROM https_credentials; DELETE FROM oauth_consents; DELETE FROM oauth_codes; DELETE FROM oauth_families; DELETE FROM agent_enrollment_nonces; DELETE FROM agent_pairing_attempts; DELETE FROM agent_revocations; DELETE FROM switch_https_revocations",
      );
      return Number(invalidated);
    });
  }

  pruneExpiredCredentials(now: number) {
    return this.#transaction(() => {
      const expired = "SELECT id FROM authorizations WHERE expires_at <= ?";
      let expiredRecordsRemoved = 0;
      for (const statement of [
        "DELETE FROM oauth_codes WHERE expires_at <= ?",
        `DELETE FROM oauth_families WHERE authorization_id IN (${expired})`,
        `DELETE FROM https_credentials WHERE authorization_id IN (${expired})`,
        "DELETE FROM oauth_consents WHERE expires_at <= ?",
        "DELETE FROM client_assertions WHERE expires_at <= ?",
        "DELETE FROM agent_enrollment_nonces WHERE expires_at <= ?",
        "DELETE FROM agent_pairing_attempts WHERE window_end <= ?",
        "DELETE FROM agent_revocations WHERE expires_at <= ?",
        "DELETE FROM switch_https_revocations WHERE expires_at <= ?",
      ]) {
        expiredRecordsRemoved += Number(
          this.#database.prepare(statement).run(now).changes,
        );
      }
      const removed = this.#database
        .prepare(
          `DELETE FROM authorizations WHERE id IN (
          SELECT id FROM authorizations WHERE expires_at <= ? ORDER BY expires_at, id LIMIT 200
        ) RETURNING profile_id, transport_id`,
        )
        .all(now - expiredConnectionRetentionMs) as {
        profile_id: string;
        transport_id: string;
      }[];
      const clearProfile = this.#database.prepare(
        `UPDATE profiles SET display_name=NULL WHERE id=?
          AND NOT EXISTS (SELECT 1 FROM authorizations WHERE profile_id=profiles.id)`,
      );
      const removeTransport = this.#database.prepare(
        `DELETE FROM transports WHERE id=? AND kind='https'
          AND NOT EXISTS (SELECT 1 FROM authorizations WHERE transport_id=transports.id)`,
      );
      for (const row of removed) {
        clearProfile.run(row.profile_id);
        removeTransport.run(row.transport_id);
      }
      const dcrRegistrationsReclaimed = this.#pruneDcrClients(now);
      const { count } = this.#database
        .prepare("SELECT COUNT(*) AS count FROM oauth_dcr_clients")
        .get() as { count: number };
      return {
        expiredRecordsRemoved,
        expiredConnectionsRemoved: removed.length,
        dcrRegistrationsReclaimed,
        dcrRegistrationsUsed: count,
      };
    });
  }

  #pruneDcrClients(now: number): number {
    const cutoff = now - dcrClientRetentionMs;
    const { changes } = this.#database
      .prepare(
        `DELETE FROM oauth_dcr_clients AS client
        WHERE client.created_at <= ? AND client.last_authorization_end <= ?
          AND NOT EXISTS (
            SELECT 1 FROM authorizations
            WHERE oauth_client_id = client.id
              AND MIN(expires_at, COALESCE(revoked_at, expires_at)) > ?
          )
          AND NOT EXISTS (
            SELECT 1 FROM oauth_consents WHERE client_id = client.id AND expires_at > ?
          )`,
      )
      .run(cutoff, cutoff, cutoff, now);
    // A registration that never opened the consent page frees its slot sooner.
    const unused = this.#database
      .prepare(
        `DELETE FROM oauth_dcr_clients AS client
        WHERE client.last_authorization_end = ? AND client.created_at <= ?
          AND NOT EXISTS (SELECT 1 FROM authorizations WHERE oauth_client_id = client.id)
          AND NOT EXISTS (SELECT 1 FROM oauth_consents WHERE client_id = client.id)`,
      )
      .run(dcrClientAwaitingConsent, now - dcrUnusedClientRetentionMs);
    return Number(changes) + Number(unused.changes);
  }

  claimClientAssertion(
    hash: string,
    expiresAt: number,
    now: number,
    host?: string,
  ): boolean {
    if (
      !/^[a-f0-9]{64}$/.test(hash) ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now
    )
      return false;
    return this.#transaction(() => {
      this.#database
        .prepare("DELETE FROM client_assertions WHERE expires_at <= ?")
        .run(now);
      const used = this.#database
        .prepare(
          `SELECT (SELECT COUNT(*) FROM client_assertions) AS total,
            (SELECT COUNT(*) FROM client_assertion_hosts) AS unlisted,
            (SELECT COUNT(*) FROM client_assertion_hosts WHERE host = ?) AS same_host`,
        )
        .get(host ?? null) as {
        total: number;
        unlisted: number;
        same_host: number;
      };
      if (
        host === undefined
          ? used.total - used.unlisted >= maxClientAssertions
          : used.unlisted >= maxClientAssertions ||
            used.same_host >= maxClientAssertionsPerHost
      )
        throw new ClientAssertionCapacityReached(
          "Client assertion capacity reached",
        );
      const claimed =
        this.#database
          .prepare(
            `
        INSERT INTO client_assertions (hash, expires_at) VALUES (?, ?)
        ON CONFLICT DO NOTHING
      `,
          )
          .run(hash, expiresAt).changes === 1;
      if (claimed && host !== undefined)
        this.#database
          .prepare(
            "INSERT INTO client_assertion_hosts (hash, host) VALUES (?, ?)",
          )
          .run(hash, host);
      return claimed;
    });
  }

  registerDcrClient(
    registration: DcrClientRegistration,
    capacity: number,
    now: number,
  ): DcrClient | undefined {
    if (
      !Number.isSafeInteger(capacity) ||
      capacity < 1 ||
      !Number.isSafeInteger(now)
    )
      throw new Error("A DCR client capacity is required");
    const id = newId("gateway_client");
    const inserted = this.#transaction(() => {
      this.#pruneDcrClients(now);
      return (
        this.#database
          .prepare(
            `
      INSERT INTO oauth_dcr_clients (id, display_name, redirect_uris, created_at, last_authorization_end)
      SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM oauth_dcr_clients) < ?
    `,
          )
          .run(
            id,
            registration.clientName,
            JSON.stringify(registration.redirectUris),
            now,
            dcrClientAwaitingConsent,
            capacity,
          ).changes === 1
      );
    });
    return inserted ? { id, ...registration } : undefined;
  }

  dcrClient(id: string): DcrClient | undefined {
    const row = this.#database
      .prepare(
        "SELECT display_name, redirect_uris FROM oauth_dcr_clients WHERE id = ?",
      )
      .get(id) as { display_name: string; redirect_uris: string } | undefined;
    if (!row) return undefined;
    const redirectUris: unknown = JSON.parse(row.redirect_uris);
    if (
      !Array.isArray(redirectUris) ||
      !redirectUris.length ||
      !redirectUris.every((uri): uri is string => typeof uri === "string")
    )
      throw new Error("Registered OAuth callbacks are invalid");
    return { id, clientName: row.display_name, redirectUris };
  }

  httpsCredentials(
    id: string,
    now: number,
    localGrantId?: string,
  ): { envelope: string; generation: number } | undefined {
    return this.#database
      .prepare(
        `
      SELECT c.envelope, c.generation FROM https_credentials c
      JOIN authorizations a ON a.id = c.authorization_id
      JOIN transports t ON t.id = a.transport_id
      WHERE a.id = ? AND a.revoked_at IS NULL AND a.reauth_required = 0
        AND a.expires_at > ? AND t.kind = 'https' AND t.disabled_at IS NULL
        AND (? IS NULL OR a.local_grant_id = ?)
    `,
      )
      .get(id, now, localGrantId ?? null, localGrantId ?? null) as
      { envelope: string; generation: number } | undefined;
  }

  replaceHttpsCredentials(
    id: string,
    envelope: string,
    expectedGeneration: number,
    now: number,
    expectedEnvelope?: string,
  ): boolean {
    return (
      this.#database
        .prepare(
          `
      UPDATE https_credentials SET envelope = ?, generation = generation + 1
      WHERE authorization_id = ? AND generation = ? AND (? IS NULL OR envelope = ?) AND EXISTS (
        SELECT 1 FROM authorizations a JOIN transports t ON t.id = a.transport_id
        WHERE a.id = https_credentials.authorization_id AND a.expires_at > ?
          AND a.revoked_at IS NULL AND a.reauth_required = 0
          AND t.kind = 'https' AND t.disabled_at IS NULL
      )
    `,
        )
        .run(
          envelope,
          id,
          expectedGeneration,
          expectedEnvelope ?? null,
          expectedEnvelope ?? null,
          now,
        ).changes === 1
    );
  }
}

function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}

function decodeProfile(row: ProfileRow): ConnectionProfile {
  return {
    id: row.id,
    instanceId: row.instance_id,
    localProfileId: row.local_profile_id,
    displayName: row.display_name,
  };
}
