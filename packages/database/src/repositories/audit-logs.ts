import { auditVersionName } from "@latex-renderer/shared/audit";
import {
  auditPrunedKey,
  auditResultJoin,
  auditResultPrefix,
  backupFailurePrefix,
  outcomeSql,
} from "../audit-outcomes.js";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { userAuditSql } from "../user-visible.js";

export interface AuditLogRow {
  id: string;
  actor_type: string;
  actor_id: string;
  action: string;
  target_type: string;
  target_id: string;
  result: string;
  ip_address: string | null;
  user_agent: string | null;
  metadata_json: string;
  created_at: string;
}
export interface AuditLogQuery {
  page: number;
  pageSize: number;
  action?: string | undefined;
  actor?: string | undefined;
  target?: string | undefined;
  result?: string | undefined;
  view?: "operations" | "entries" | undefined;
  outcome?: "succeeded" | "failed" | "in_progress" | "no_result" | undefined;
  from?: string | undefined;
  to?: string | undefined;
}
type AuditEntry = AuditLogRow & { backupFailure?: "data_growth" };
export interface AuditLogPage {
  items: (AuditEntry & {
    outcome: string;
    actor_name: string | null;
    target_name: string | null;
    completion?: AuditEntry;
  })[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

// Materialize the page before the indexed display lookups. Names are never
// copied into audit metadata or the export.
const names = `
 CASE p.actor_type
 WHEN 'user' THEN u.display_name
 WHEN 'oauth' THEN coalesce(u.display_name,c.client_name)
 WHEN 'service_account' THEN s.name
 WHEN 'admin_key' THEN k.name WHEN 'api_key' THEN k.name END AS actor_name,
 CASE p.target_type
 WHEN 'user' THEN (SELECT display_name FROM users WHERE id=p.target_id)
 WHEN 'service_account' THEN (SELECT name FROM service_accounts WHERE id=p.target_id)
 WHEN 'api_key' THEN (SELECT name FROM api_keys WHERE id=p.target_id)
 WHEN 'oauth_client' THEN (SELECT client_name FROM remote_mcp_clients WHERE client_id=p.target_id)
 WHEN 'project' THEN (SELECT display_name FROM projects WHERE id=p.target_id AND deleted_at IS NULL)
 WHEN 'project_revision' THEN (SELECT display_name FROM project_revisions WHERE id=p.target_id)
 WHEN 'font' THEN (SELECT filename FROM font_versions WHERE id=p.target_id AND state<>'deleting')
 WHEN 'source' THEN (SELECT coalesce((SELECT display_name FROM project_revisions WHERE source_id=src.id LIMIT 1),
  CASE WHEN json_valid(paths_json) THEN json_extract(paths_json,'$[0]') END,src.id)
  FROM sources src WHERE src.id=p.target_id AND src.status<>'deleted')
 WHEN 'job' THEN coalesce(r.display_name,j.entrypoint)
 WHEN 'render' THEN coalesce(r.display_name,j.entrypoint)
 ELSE p.target_id END AS target_name`;

const prunedBefore = `(SELECT value_json->>'$' FROM system_settings WHERE key='${auditPrunedKey}')`;

export interface AuditOperation {
  id: string;
  action: string;
  target: string;
  startedAt: string;
  finishedAt?: string;
  result?: "succeeded" | "failed";
  metadata: Record<string, string>;
}

export class AuditLogsRepository {
  constructor(private readonly db: DatabaseSync) {}
  list(limit = 1000): AuditLogRow[] {
    return this.db
      .prepare(
        `SELECT id,actor_type,actor_id,action,target_type,target_id,result,ip_address,user_agent,metadata_json,created_at
      FROM audit_logs WHERE ${userAuditSql} ORDER BY created_at DESC LIMIT ?`,
      )
      .all(limit) as unknown as AuditLogRow[];
  }

  // Readers can replay the same journal concurrently. Insert the synthetic
  // request only for operations without a matching caller (scheduled work).
  observe(operations: AuditOperation[]) {
    if (!operations.length) return;
    const values = JSON.stringify(operations);
    const history = `WITH history AS (
       SELECT value->>'id' AS operation_id,value->>'action' AS verb,value->>'target' AS kind,
              value->>'startedAt' AS started,value->>'finishedAt' AS finished,
              value->>'result' AS outcome,value->>'metadata' AS metadata
       FROM json_each(?)
    )`;
    // systemd may not know the invocation yet when a backup is requested. Such
    // a request belongs only to the first run that starts after it. Later runs
    // get their own entries.
    const match = `a.target_type=h.kind AND a.action=h.verb AND a.result='requested'
      AND (a.target_id=h.operation_id OR (h.kind='system' AND a.id=(
        SELECT b.id FROM audit_logs b WHERE b.target_type='system' AND b.target_id='backup'
          AND b.action=h.verb AND b.result='requested'
          AND b.created_at<=strftime('%Y-%m-%dT%H:%M:%fZ',h.started,'+5 seconds')
          AND b.created_at>=strftime('%Y-%m-%dT%H:%M:%fZ',h.started,'-15 minutes')
          AND NOT EXISTS(SELECT 1 FROM history e
            WHERE e.kind=h.kind AND e.verb=h.verb AND e.started<h.started
              AND e.started>=strftime('%Y-%m-%dT%H:%M:%fZ',b.created_at,'-5 seconds'))
        ORDER BY b.created_at DESC LIMIT 1)))`;
    // Another reader can see an operation before its caller has recorded the
    // request. Manager requests end within 30 seconds, so wait longer than that.
    // A backup request can be up to 15 minutes older than its run, so cleanup
    // can have removed it although the run started after the cutoff. The insert
    // checks this again in case cleanup commits after the first read.
    const missing = `h.started<=strftime('%Y-%m-%dT%H:%M:%fZ','now','-45 seconds')
      AND h.started>=coalesce(strftime('%Y-%m-%dT%H:%M:%fZ',${prunedBefore},'+15 minutes'),'')
      AND NOT EXISTS(SELECT 1 FROM audit_logs a WHERE ${match})`;
    const pending = `FROM history h CROSS JOIN audit_logs a ON ${match}
        WHERE h.finished IS NOT NULL AND h.outcome IS NOT NULL AND NOT EXISTS(
         SELECT 1 FROM audit_logs f WHERE f.id='${auditResultPrefix}'||a.id)`;
    // Repeated status reads should not need a SQLite writer lock.
    if (
      this.db
        .prepare(`${history} SELECT 1 FROM history h WHERE ${missing} LIMIT 1`)
        .get(values)
    ) {
      this.db
        .prepare(
          `${history} INSERT INTO audit_logs(id,actor_type,actor_id,action,target_type,target_id,result,metadata_json,created_at)
      SELECT 'audit_manager_'||operation_id,'system','manager',verb,kind,operation_id,'requested',metadata,started
        FROM history h WHERE ${missing} ON CONFLICT(id) DO NOTHING`,
        )
        .run(values);
    }
    if (this.db.prepare(`${history} SELECT 1 ${pending} LIMIT 1`).get(values)) {
      this.db
        .prepare(
          `${history} INSERT INTO audit_logs(id,actor_type,actor_id,action,target_type,target_id,result,metadata_json,created_at)
      SELECT '${auditResultPrefix}'||a.id,a.actor_type,a.actor_id,a.action,a.target_type,a.target_id,h.outcome,
       json_set(h.metadata,'$.requestId',a.id),h.finished ${pending} ON CONFLICT(id) DO NOTHING`,
        )
        .run(values);
    }
  }

  /** False for an entry that exists or that cleanup can have removed. */
  canReplay(id: string, at: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 WHERE ?>=coalesce(${prunedBefore},'')
        AND NOT EXISTS(SELECT 1 FROM audit_logs WHERE id=?)`,
        )
        .get(at, id) !== undefined
    );
  }

  // Audit rows are immutable and their raw metadata is exported and readable
  // by all audit readers. Keep the owner-only classification separate. Never
  // accept the time-based match for a request whose target was just "backup".
  recordBackupGrowth(id: string, finishedAt: string) {
    if (!/^backup_create_[a-f0-9]{32}$/.test(id)) return;
    const request = "audit_manager_" + id;
    const key = backupFailurePrefix + auditResultPrefix + request;
    if (this.db.prepare("SELECT 1 FROM system_settings WHERE key=?").get(key))
      return;
    this.db
      .prepare(
        `INSERT INTO system_settings(key,value_json,updated_by,updated_at)
       SELECT ?, '"data_growth"', 'system', f.created_at
       FROM audit_logs a ${auditResultJoin}
       WHERE a.id=? AND a.action='backup.create_requested' AND a.target_type='system' AND a.target_id=?
         AND f.action=a.action AND f.target_type=a.target_type AND f.target_id=a.target_id
         AND f.result='failed' AND f.created_at=? AND f.metadata_json=json_object('requestId',a.id)
       ON CONFLICT(key) DO NOTHING`,
      )
      .run(key, request, id, finishedAt);
  }

  search(
    query: AuditLogQuery,
    liveIds: string[] = [],
    includeBackupFailure = false,
  ): AuditLogPage {
    const grouped = query.view === "operations";
    const clauses: string[] = [],
      values: SQLInputValue[] = [];
    const like = (value: string) =>
      `%${value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
    if (query.action) {
      clauses.push(grouped ? "action = ?" : "action LIKE ? ESCAPE '\\'");
      values.push(grouped ? query.action : like(query.action));
    }
    if (query.actor) {
      clauses.push(
        "(actor_type LIKE ? ESCAPE '\\' OR actor_id LIKE ? ESCAPE '\\')",
      );
      const value = like(query.actor);
      values.push(value, value);
    }
    if (query.target) {
      clauses.push(
        "(target_type LIKE ? ESCAPE '\\' OR target_id LIKE ? ESCAPE '\\')",
      );
      const value = like(query.target);
      values.push(value, value);
    }
    if (query.result) {
      if (grouped) {
        clauses.push(
          `(result=? OR (result='requested' AND EXISTS(SELECT 1 FROM audit_logs linked WHERE linked.id='${auditResultPrefix}'||audit_logs.id AND linked.result=?)))`,
        );
        values.push(query.result, query.result);
      } else {
        clauses.push("result = ?");
        values.push(query.result);
      }
    }
    if (query.from) {
      clauses.push("created_at >= ?");
      values.push(query.from);
    }
    if (query.to) {
      clauses.push("created_at <= ?");
      values.push(query.to);
    }
    if (grouped)
      clauses.push(
        `(id NOT GLOB '${auditResultPrefix}*' OR NOT EXISTS(SELECT 1 FROM audit_logs req WHERE req.id=substr(audit_logs.id,${auditResultPrefix.length + 1})))`,
      );
    const where = ` WHERE ${userAuditSql} ${clauses.map((c) => " AND " + c).join("")}`;
    const resolved = `SELECT a.*,${outcomeSql("?")} AS outcome,f.id AS completion_id
      FROM (SELECT * FROM audit_logs${where}) a ${auditResultJoin}`;
    const filtered = `FROM (${resolved})${query.outcome ? " WHERE outcome=?" : ""}`;
    const params = [
      JSON.stringify(liveIds),
      ...values,
      ...(query.outcome ? [query.outcome] : []),
    ];
    const total = Number(
      (query.outcome
        ? this.db.prepare("SELECT COUNT(*) AS count " + filtered).get(...params)
        : this.db
            .prepare("SELECT COUNT(*) AS count FROM audit_logs" + where)
            .get(...values)
      )?.count,
    );
    const offset = (query.page - 1) * query.pageSize;
    const growth = includeBackupFailure
      ? `EXISTS(SELECT 1 FROM system_settings s
          WHERE s.key='${backupFailurePrefix}'||coalesce(p.completion_id,p.id)
            AND s.updated_at=coalesce(f.created_at,p.created_at)
            AND s.value_json='"data_growth"' AND s.updated_by='system')`
      : "0";
    const rows = this.db
      .prepare(
        `WITH page AS MATERIALIZED
      (SELECT * ${filtered} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?)
      SELECT p.*, ${names},f.result AS final_result,f.created_at AS finished_at,f.metadata_json AS final_metadata,
             ${growth} AS data_growth
      FROM page p
      LEFT JOIN users u ON u.id=p.actor_id
      LEFT JOIN remote_mcp_clients c ON c.client_id=p.actor_id
      LEFT JOIN service_accounts s ON s.id=p.actor_id
      LEFT JOIN api_keys k ON k.id=p.actor_id
      LEFT JOIN jobs j ON j.id=p.target_id AND j.status<>'deleted'
      LEFT JOIN project_revisions r ON r.id=j.project_revision_id
      LEFT JOIN audit_logs f ON f.id=p.completion_id
      ORDER BY p.created_at DESC,p.id DESC`,
      )
      .all(
        ...params,
        query.pageSize,
        offset,
      ) as unknown as (AuditLogPage["items"][number] & {
      data_growth: number;
      completion_id: string | null;
      final_result: string;
      finished_at: string;
      final_metadata: string | null;
    })[];
    const items = rows.map(
      ({
        data_growth,
        completion_id,
        final_result,
        finished_at,
        final_metadata,
        ...row
      }) => {
        if (
          row.target_type === "application_update" ||
          row.target_type === "tex_environment"
        ) {
          const version = auditVersionName({
            ...row,
            metadata_json: final_metadata ?? row.metadata_json,
          });
          if (version) row.target_name = version;
        }
        const detail =
          data_growth &&
          row.action === "backup.create_requested" &&
          row.target_type === "system" &&
          /^backup_create_[a-f0-9]{32}$/.test(row.target_id) &&
          (completion_id ?? row.id) ===
            auditResultPrefix + "audit_manager_" + row.target_id &&
          (completion_id ? final_result : row.result) === "failed"
            ? { backupFailure: "data_growth" as const }
            : {};
        if (!completion_id) return { ...row, ...detail };
        const { actor_type, actor_id, action, target_type, target_id } = row;
        return {
          ...row,
          completion: {
            id: completion_id,
            actor_type,
            actor_id,
            action,
            target_type,
            target_id,
            result: final_result,
            ...detail,
            created_at: finished_at,
            metadata_json: final_metadata ?? "{}",
            ip_address: null,
            user_agent: null,
          },
        };
      },
    );
    return {
      items,
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.ceil(total / query.pageSize),
    };
  }
}
