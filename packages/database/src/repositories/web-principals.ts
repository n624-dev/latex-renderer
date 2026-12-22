import type { DatabaseSync } from "node:sqlite";
import { newId, nowIso } from "@latex-renderer/shared";
import type { ServiceAccountsRepository } from "./service-accounts.js";
import { withWriteTransaction } from "../write-transaction.js";

export interface WebPrincipalRow {
  user_id: string;
  service_account_id: string;
  api_key_id: string;
  created_at: string;
}

export class WebPrincipalsRepository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly accounts: ServiceAccountsRepository,
  ) {}

  get(userId: string): WebPrincipalRow | undefined {
    return this.db
      .prepare("SELECT * FROM web_principals WHERE user_id=?")
      .get(userId) as unknown as WebPrincipalRow | undefined;
  }

  ensure(userId: string): WebPrincipalRow {
    return withWriteTransaction(
      this.db,
      () => this.get(userId) ?? this.create(userId),
    );
  }

  private create(userId: string): WebPrincipalRow {
    const timestamp = nowIso(),
      principal: WebPrincipalRow = {
        user_id: userId,
        service_account_id: newId("sa"),
        api_key_id: newId("key"),
        created_at: timestamp,
      };
    this.accounts.insert({
      id: principal.service_account_id,
      ownerUserId: userId,
      name: this.accounts.principalName(
        userId,
        "Web",
        principal.service_account_id,
      ),
      clientType: "generic",
      timestamp,
    });
    this.db
      .prepare(
        `INSERT INTO api_keys
        (id,service_account_id,name,prefix,kind,secret_hash,pepper_id,scopes_json,created_at,created_by)
        VALUES (?,?,?,?,?,?,?,?,?,'web-principal')`,
      )
      .run(
        principal.api_key_id,
        principal.service_account_id,
        "Web rendering principal",
        `web_${principal.api_key_id.slice(4)}`,
        "render",
        "0".repeat(64),
        "web-principal",
        JSON.stringify(["render:create", "render:read:own"]),
        timestamp,
      );
    this.db
      .prepare(
        `INSERT INTO web_principals(user_id,service_account_id,api_key_id,created_at)
         VALUES (?,?,?,?)`,
      )
      .run(
        principal.user_id,
        principal.service_account_id,
        principal.api_key_id,
        principal.created_at,
      );
    return principal;
  }

  ensureAll(): number {
    return withWriteTransaction(this.db, () => {
      const users = this.db
        .prepare(
          "SELECT id FROM users WHERE NOT EXISTS (SELECT 1 FROM web_principals WHERE user_id=users.id) ORDER BY created_at",
        )
        .all() as Array<{ id: string }>;
      for (const user of users) this.create(user.id);
      return users.length;
    });
  }
}
