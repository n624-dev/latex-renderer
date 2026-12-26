/** SQL fragments only accept repository-owned identifiers, never request input. */
export function userServiceAccountSql(column: string): string {
  return `${column} IN (SELECT id FROM service_accounts WHERE purpose='user')`;
}

export function userJobSql(alias = "jobs"): string {
  return userServiceAccountSql(`${alias}.service_account_id`);
}

// Drive the join from Project revisions even after ANALYZE on a Job table
// where most project_revision_id values are NULL.
export const projectLinkedJobIdsSql = `
  SELECT j.id FROM project_revisions r
  CROSS JOIN jobs j INDEXED BY idx_jobs_project_revision ON j.project_revision_id=r.id
  WHERE r.project_id=:projectId
  UNION SELECT job_id FROM job_draft_inputs INDEXED BY idx_job_draft_inputs_project
    WHERE project_id=:projectId
`;

// For queries with service_accounts AS s, use indexed lookups by account ID.
// The channel label stays independent of the stored account name.
export const internalPrincipalLabelSql = `CASE
  WHEN EXISTS (SELECT 1 FROM web_principals WHERE service_account_id=s.id) THEN 'Web'
  WHEN EXISTS (SELECT 1 FROM remote_mcp_principals WHERE service_account_id=s.id) THEN 'Remote MCP'
END`;

// Web and MCP accounting rows can own visible Jobs, while credential
// management is restricted to independently issued keys and accounts.
export function separateFromInternalPrincipals(
  column: "id",
  field: "service_account_id" | "api_key_id",
): string {
  return `${column} NOT IN (
    SELECT ${field} FROM web_principals
    UNION ALL SELECT ${field} FROM remote_mcp_principals
  )`;
}
/** The diagnostic log export is deliberately unfiltered; only its Web/API view is filtered. */
export const userAuditSql = `
  NOT EXISTS (SELECT 1 FROM internal_resource_tombstones t
    WHERE (t.kind=actor_type AND t.id=actor_id)
       OR (t.kind=CASE WHEN target_type='render' THEN 'job' ELSE target_type END AND t.id=target_id))
  AND
  NOT (actor_type='service_account' AND actor_id IN
    (SELECT id FROM service_accounts WHERE purpose='production-smoke'))
  AND NOT (actor_type='api_key' AND actor_id IN
    (SELECT k.id FROM api_keys k JOIN service_accounts s ON s.id=k.service_account_id WHERE s.purpose='production-smoke'))
  AND NOT (target_type='service_account' AND target_id IN
    (SELECT id FROM service_accounts WHERE purpose='production-smoke'))
  AND NOT (target_type='api_key' AND target_id IN
    (SELECT k.id FROM api_keys k JOIN service_accounts s ON s.id=k.service_account_id WHERE s.purpose='production-smoke'))
  AND NOT (target_type IN ('job','render') AND target_id IN
    (SELECT j.id FROM jobs j JOIN service_accounts s ON s.id=j.service_account_id WHERE s.purpose='production-smoke'))
  AND NOT (target_type='source' AND target_id IN
    (SELECT id FROM sources WHERE purpose='production-smoke'))
  AND NOT (target_type='system' AND target_id='production-smoke')`;
