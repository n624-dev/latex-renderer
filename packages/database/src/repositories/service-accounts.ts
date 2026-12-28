import type { DatabaseSync } from "node:sqlite";
import type { UserRow } from "./users.js";
import { withWriteTransaction } from "../write-transaction.js";
import {
  internalPrincipalLabelSql,
  separateFromInternalPrincipals,
} from "../user-visible.js";

const external = separateFromInternalPrincipals("id", "service_account_id");
import {
  decodePageCursor,
  encodePageCursor,
  type Page,
} from "@latex-renderer/shared";

export interface ServiceAccountRow {
  id: string;
  owner_user_id: string;
  name: string;
  client_type: "codex" | "claude-code" | "mcp" | "ci" | "generic";
  status: "active" | "disabled";
  security_version: number;
  created_at: string;
  updated_at: string;
}

export class ServiceAccountsRepository {
  constructor(private readonly db: DatabaseSync) {}

  list(limit = 500): ServiceAccountRow[] {
    return this.db
      .prepare(
        `SELECT id,owner_user_id,name,client_type,status,security_version,created_at,updated_at
      FROM service_accounts WHERE purpose='user' AND ${external} ORDER BY created_at DESC LIMIT ?`,
      )
      .all(limit) as unknown as ServiceAccountRow[];
  }

  listPage(
    options: {
      cursor?: string | undefined;
      limit?: number | undefined;
      query?: string | undefined;
    } = {},
  ): Page<ServiceAccountRow> {
    const limit = options.limit ?? 50,
      cursor = decodePageCursor(
        options.cursor,
        ["createdAt", "id"],
        "admin-service-accounts",
      ),
      conditions: string[] = ["purpose='user'", external],
      params: Array<string | number> = [],
      query = options.query?.trim().toLowerCase();
    if (query !== undefined && query !== "") {
      conditions.push(
        "(instr(lower(id),?)>0 OR instr(lower(name),?)>0 OR instr(lower(owner_user_id),?)>0 OR instr(lower(client_type),?)>0)",
      );
      params.push(query, query, query, query);
    }
    if (cursor !== undefined) {
      conditions.push("(created_at < ? OR (created_at = ? AND id < ?))");
      params.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    params.push(limit + 1);
    const rows = this.db
      .prepare(
        `SELECT id,owner_user_id,name,client_type,status,security_version,created_at,updated_at
         FROM service_accounts${conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""}
         ORDER BY created_at DESC,id DESC LIMIT ?`,
      )
      .all(...params) as unknown as ServiceAccountRow[];
    const filterConditions = conditions.filter(
        (condition) => !condition.startsWith("(created_at <"),
      ),
      filterParams = params.slice(
        0,
        params.length - 1 - (cursor === undefined ? 0 : 3),
      ),
      total = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS count FROM service_accounts${filterConditions.length ? ` WHERE ${filterConditions.join(" AND ")}` : ""}`,
          )
          .get(...filterParams) as { count: number }
      ).count;
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    const last = rows.at(-1);
    return {
      items: rows,
      hasMore,
      nextCursor:
        hasMore && last !== undefined
          ? encodePageCursor(
              { createdAt: last.created_at, id: last.id },
              "admin-service-accounts",
            )
          : null,
      total,
    };
  }

  get(id: string): ServiceAccountRow | undefined {
    return this.db
      .prepare(
        `SELECT id,owner_user_id,name,client_type,status,security_version,created_at,updated_at
      FROM service_accounts WHERE id=? AND purpose='user' AND ${external}`,
      )
      .get(id) as unknown as ServiceAccountRow | undefined;
  }

  private accountByName(ownerUserId: string, name: string) {
    return this.db
      .prepare(
        `SELECT s.id, ${internalPrincipalLabelSql} AS principal
        FROM service_accounts s WHERE s.owner_user_id=? AND s.name=?`,
      )
      .get(ownerUserId, name) as
      { id: string; principal: "Web" | "Remote MCP" | null } | undefined;
  }

  nameExists(ownerUserId: string, name: string): boolean {
    const account = this.accountByName(ownerUserId, name);
    return account !== undefined && account.principal === null;
  }

  // Internal storage names are never reserved in the ordinary namespace.
  // Check the physical index under the write lock, including disabled accounts.
  principalName(
    ownerUserId: string,
    label: "Web" | "Remote MCP",
    id: string,
  ): string {
    const occupied = this.db.prepare(
      "SELECT 1 FROM service_accounts WHERE owner_user_id=? AND name=?",
    );
    const base = `${label} (${id})`;
    let name = base;
    for (let suffix = 2; occupied.get(ownerUserId, name); suffix += 1)
      name = `${base} ${suffix}`;
    return name;
  }

  // Move only a linked principal, including one provisioned by an older release.
  // Its identity, credentials, timestamps and security version stay unchanged.
  private releasePrincipalName(ownerUserId: string, name: string): void {
    const account = this.accountByName(ownerUserId, name);
    if (account === undefined || account.principal === null) return;
    const replacement = this.principalName(
      ownerUserId,
      account.principal,
      account.id,
    );
    this.db
      .prepare("UPDATE service_accounts SET name=? WHERE id=?")
      .run(replacement, account.id);
  }

  ownersOfActiveAccounts(ids: string[]) {
    type Owner = Pick<UserRow, "id" | "security_version" | "role" | "status">;
    const owners = new Map<string, Owner>();
    if (!ids.length) return owners;
    const rows = this.db
      .prepare(
        `SELECT s.id AS account_id,u.id,u.security_version,u.role,u.status
       FROM (SELECT id,owner_user_id FROM service_accounts
             WHERE id IN (${ids.map(() => "?").join(",")})
               AND status='active' AND purpose='user' AND ${external}) s
       JOIN users u ON u.id=s.owner_user_id`,
      )
      .all(...ids) as unknown as (Owner & { account_id: string })[];
    for (const row of rows) owners.set(row.account_id, row);
    return owners;
  }

  activeExists(id: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM service_accounts WHERE id=? AND status='active' AND purpose='user' AND ${external}`,
        )
        .get(id) !== undefined
    );
  }

  countActiveForOwner(ownerUserId: string): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM service_accounts WHERE owner_user_id=? AND status='active' AND purpose='user' AND ${external}`,
        )
        .get(ownerUserId) as { count: number }
    ).count;
  }

  insert(input: {
    id: string;
    ownerUserId: string;
    name: string;
    clientType: ServiceAccountRow["client_type"];
    timestamp: string;
  }): void {
    withWriteTransaction(this.db, () => {
      this.releasePrincipalName(input.ownerUserId, input.name);
      this.db
        .prepare(
          `INSERT INTO service_accounts(id,owner_user_id,name,client_type,status,security_version,created_at,updated_at)
          VALUES (?,?,?,?,'active',1,?,?)`,
        )
        .run(
          input.id,
          input.ownerUserId,
          input.name,
          input.clientType,
          input.timestamp,
          input.timestamp,
        );
    });
  }

  setStatus(
    id: string,
    status: ServiceAccountRow["status"],
    timestamp: string,
  ): number {
    return Number(
      this.db
        .prepare(
          `UPDATE service_accounts SET status=?,security_version=security_version+1,updated_at=? WHERE id=? AND purpose='user' AND ${external}`,
        )
        .run(status, timestamp, id).changes,
    );
  }

  update(
    id: string,
    input: {
      name?: string | undefined;
      clientType?: ServiceAccountRow["client_type"] | undefined;
    },
    timestamp: string,
  ): number {
    return withWriteTransaction(this.db, () => {
      if (input.name !== undefined) {
        const account = this.get(id);
        if (account === undefined) return 0;
        this.releasePrincipalName(account.owner_user_id, input.name);
      }
      return Number(
        this.db
          .prepare(
            `UPDATE service_accounts SET name=COALESCE(?,name),client_type=COALESCE(?,client_type),security_version=security_version+1,updated_at=? WHERE id=? AND purpose='user' AND ${external}`,
          )
          .run(input.name ?? null, input.clientType ?? null, timestamp, id)
          .changes,
      );
    });
  }
}
