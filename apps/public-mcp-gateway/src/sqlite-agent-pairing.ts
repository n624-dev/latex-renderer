import type { DatabaseSync } from "node:sqlite";
import {
  hasMcpBase,
  mcpConsentOptions,
  prepareFontsScope,
  type RendererMcpScope,
} from "@latex-renderer/contracts";
import { callbackHost } from "./oauth-redirects.js";
import type { VerifiedAgentChannel } from "./agent-channels.js";
import {
  pairingLifetimeMs,
  type AgentPairingStore,
  type ClaimedPairing,
  type LocalPairingApproval,
  type PairingAttemptLimits,
  type ApprovedPairing,
} from "./agent-pairing.js";
import { decodeStoredScopes } from "./connections.js";
import {
  authorizationLifetimeMs,
  type ConsentProof,
  type OAuthAuthorizationRequest,
  type SwitchPairingRequest,
} from "./oauth-tokens.js";

export class SqliteAgentPairing implements AgentPairingStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly write: <T>(operation: () => T) => T,
    private readonly hasBaseAccess: (
      instance: string,
      profile: string,
      now: number,
    ) => boolean,
  ) {}

  start(
    proof: ConsentProof,
    codeHash: string,
    request: OAuthAuthorizationRequest | SwitchPairingRequest,
    now: number,
    expiresAt: number,
  ): "created" | "collision" | "unavailable" {
    return this.write(() => {
      const consent = this.db
        .prepare(
          `
        SELECT expires_at FROM oauth_consents WHERE id = ? AND browser_hash = ? AND request_hash = ? AND expires_at > ?
      `,
        )
        .get(proof.id, proof.browserHash, proof.requestHash, now);
      if (typeof consent?.expires_at !== "number") return "unavailable";
      this.db
        .prepare("DELETE FROM agent_pairings WHERE expires_at <= ?")
        .run(now);
      if (
        this.db
          .prepare("SELECT 1 FROM agent_pairings WHERE consent_id = ?")
          .get(proof.id)
      )
        return "unavailable";
      const inserted = this.db
        .prepare(
          `
        INSERT INTO agent_pairings (consent_id, code_hash, client_id, scopes, expires_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT (code_hash) DO NOTHING
      `,
        )
        .run(
          proof.id,
          codeHash,
          request.clientId,
          JSON.stringify(request.scopes),
          Math.min(expiresAt, consent.expires_at),
        );
      if (inserted.changes !== 1) return "collision";
      const switching = "authorizationId" in request;
      if (switching)
        this.db
          .prepare("INSERT INTO switch_pairings (consent_id) VALUES (?)")
          .run(proof.id);
      const host = switching
        ? request.callbackHost
        : callbackHost(request.redirectUri);
      if (host)
        this.db
          .prepare("INSERT INTO pairing_callbacks VALUES (?, ?)")
          .run(proof.id, host);
      return "created";
    });
  }

  claim(
    agent: VerifiedAgentChannel,
    codeHash: string,
    profileId: string,
    nonce: string,
    now: number,
    limits: PairingAttemptLimits,
    permissionChoices = false,
    prepareFonts = false,
  ): ClaimedPairing | undefined {
    return this.write(() => {
      if (!this.#activeAgent(agent) || !this.#takeAttempt(agent, now, limits))
        return undefined;
      const row = this.db
        .prepare(
          `
        SELECT consent_id, client_id, scopes, expires_at FROM agent_pairings
        WHERE code_hash = ? AND expires_at > ? AND transport_id IS NULL
      `,
        )
        .get(codeHash, now) as
        | {
            consent_id: string;
            client_id: string;
            scopes: string;
            expires_at: number;
          }
        | undefined;
      if (!row) return undefined;
      // Keep switches capped at their original grant. A new Renderer and
      // agent negotiate the wider offer before the one-time local approval.
      let scopes = decodeStoredScopes(row.scopes);
      if (!permissionChoices || !prepareFonts)
        scopes = scopes.filter((scope) => scope !== prepareFontsScope);
      if (!scopes.length) return undefined;
      if (
        !this.db
          .prepare("SELECT 1 FROM switch_pairings WHERE consent_id = ?")
          .get(row.consent_id)
      ) {
        // The 1.10.1 approval form already has an unchecked cancellation
        // box when requested. It cannot ask separately about deletion.
        scopes = permissionChoices
          ? mcpConsentOptions(
              scopes,
              hasMcpBase(scopes) ||
                this.hasBaseAccess(agent.instanceId, profileId, now),
              prepareFonts,
            )
          : scopes.filter((scope) => scope !== "mcp:delete");
        if (!scopes.length) return undefined;
      }
      const claimed = this.db
        .prepare(
          `
          UPDATE agent_pairings SET transport_id = ?, local_profile_id = ?, nonce = ?, scopes = ?
          WHERE consent_id = ? AND transport_id IS NULL AND expires_at > ?
        `,
        )
        .run(
          agent.transportId,
          profileId,
          nonce,
          JSON.stringify(scopes),
          row.consent_id,
          now,
        );
      if (claimed.changes !== 1) return undefined;
      const host = this.db
        .prepare("SELECT host FROM pairing_callbacks WHERE consent_id = ?")
        .get(row.consent_id)?.host;
      return {
        ...(typeof host === "string" ? { callbackHost: host } : {}),
        id: row.consent_id,
        nonce,
        clientId: row.client_id,
        scopes,
        expiresAt: row.expires_at,
      };
    });
  }

  approve(
    agent: VerifiedAgentChannel,
    approval: LocalPairingApproval,
    now: number,
  ): boolean {
    return this.write(() => {
      if (!this.#activeAgent(agent)) return false;
      const binding = [
        approval.id,
        agent.transportId,
        approval.localProfileId,
        approval.nonce,
        now,
      ] as const;
      const condition =
        "consent_id = ? AND transport_id = ? AND local_profile_id = ? AND nonce = ? AND expires_at > ? AND local_grant_id IS NULL";
      const row = this.db
        .prepare(`SELECT scopes FROM agent_pairings WHERE ${condition}`)
        .get(...binding);
      if (typeof row?.scopes !== "string") return false;
      const requested = decodeStoredScopes(row.scopes);
      if (approval.scopes.some((scope) => !requested.includes(scope))) {
        this.db
          .prepare(
            "UPDATE switch_pairings SET refused = 1 WHERE consent_id = ?",
          )
          .run(approval.id);
        return false;
      }
      if (
        this.db
          .prepare("SELECT 1 FROM switch_pairings WHERE consent_id = ?")
          .get(approval.id)
      ) {
        // Hold delivery while the pairing is live. Expiry or cancellation releases
        // the revocation even if the browser or gateway has since closed.
        if (
          this.db
            .prepare(
              "SELECT 1 FROM authorizations WHERE instance_id = ? AND local_grant_id = ?",
            )
            .get(agent.instanceId, approval.localGrantId)
        )
          return false;
        if (
          !this.db
            .prepare("INSERT OR IGNORE INTO agent_revocations VALUES (?, ?, ?)")
            .run(
              agent.transportId,
              approval.localGrantId,
              now + authorizationLifetimeMs,
            ).changes
        )
          return false;
      }
      return (
        this.db
          .prepare(
            `UPDATE agent_pairings SET local_grant_id = ?, approved_scopes = ? WHERE ${condition}`,
          )
          .run(
            approval.localGrantId,
            JSON.stringify([...new Set(approval.scopes)]),
            ...binding,
          ).changes === 1
      );
    });
  }

  approvedGrant(proof: ConsentProof, now: number): ApprovedPairing | undefined {
    const row = this.db
      .prepare(
        `
      SELECT t.instance_id, p.transport_id, p.local_profile_id, p.local_grant_id, p.approved_scopes
      FROM agent_pairings p JOIN oauth_consents c ON c.id = p.consent_id
      JOIN transports t ON t.id = p.transport_id
      WHERE c.id = ? AND c.browser_hash = ? AND c.request_hash = ? AND c.expires_at > ?
        AND p.expires_at > ? AND p.local_grant_id IS NOT NULL AND t.kind = 'agent' AND t.disabled_at IS NULL
    `,
      )
      .get(proof.id, proof.browserHash, proof.requestHash, now, now) as
      | {
          instance_id: string;
          transport_id: string;
          local_profile_id: string;
          local_grant_id: string;
          approved_scopes: string;
        }
      | undefined;
    if (!row) return undefined;
    return {
      instanceId: row.instance_id,
      transportId: row.transport_id,
      localProfileId: row.local_profile_id,
      localGrantId: row.local_grant_id,
      scopes: decodeStoredScopes(row.approved_scopes),
    };
  }

  #activeAgent(agent: VerifiedAgentChannel): boolean {
    return (
      this.db
        .prepare(
          `
      SELECT 1 FROM transports WHERE id = ? AND instance_id = ? AND agent_public_key = ?
        AND kind = 'agent' AND disabled_at IS NULL
    `,
        )
        .get(agent.transportId, agent.instanceId, agent.publicKey) !== undefined
    );
  }

  #takeAttempt(
    agent: VerifiedAgentChannel,
    now: number,
    limits: PairingAttemptLimits,
  ): boolean {
    const windowEnd =
      (Math.floor(now / pairingLifetimeMs) + 1) * pairingLifetimeMs;
    this.db
      .prepare("DELETE FROM agent_pairing_attempts WHERE window_end <= ?")
      .run(now);
    const counters = [
      ["all", limits.total],
      [`instance:${agent.instanceId}`, limits.perInstance],
      [`transport:${agent.transportId}`, limits.perTransport],
    ] as const;
    const lookup = this.db.prepare(
      "SELECT count FROM agent_pairing_attempts WHERE bucket = ? AND window_end = ?",
    );
    if (
      counters.some(
        ([bucket, limit]) =>
          Number(lookup.get(bucket, windowEnd)?.count ?? 0) >= limit,
      )
    )
      return false;
    const increment = this.db.prepare(`
      INSERT INTO agent_pairing_attempts (bucket, window_end, count) VALUES (?, ?, 1)
      ON CONFLICT (bucket, window_end) DO UPDATE SET count = count + 1
    `);
    for (const [bucket] of counters) increment.run(bucket, windowEnd);
    return true;
  }
}

export function samePairingScopes(
  approved: readonly RendererMcpScope[],
  requested: readonly RendererMcpScope[],
): boolean {
  const distinct = new Set(requested);
  return (
    distinct.size === approved.length &&
    approved.every((scope) => distinct.has(scope))
  );
}
