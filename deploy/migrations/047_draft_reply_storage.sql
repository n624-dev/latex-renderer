BEGIN IMMEDIATE;
ALTER TABLE idempotency_records ADD COLUMN draft_owner_user_id TEXT;
-- Include an allowance for row and index metadata and a minimum charge per reply.
ALTER TABLE idempotency_records ADD COLUMN draft_retained_bytes INTEGER
  GENERATED ALWAYS AS (CASE WHEN operation='remote_mcp.apply_project_changes'
    THEN MAX(4096, 512 + COALESCE(length(CAST(response_json AS BLOB)),0)) END) VIRTUAL;
UPDATE idempotency_records AS r
SET draft_owner_user_id=CASE r.actor_type
  WHEN 'oauth' THEN r.actor_id
  WHEN 'api_key' THEN (
    SELECT sa.owner_user_id FROM api_keys AS k
    JOIN service_accounts AS sa ON sa.id=k.service_account_id
    WHERE k.id=r.actor_id
  ) END
WHERE r.operation='remote_mcp.apply_project_changes';
CREATE INDEX idx_idempotency_draft_storage
  ON idempotency_records(draft_owner_user_id,draft_retained_bytes)
  WHERE draft_retained_bytes IS NOT NULL;
CREATE INDEX idx_draft_reply_expiry
  ON idempotency_records(expires_at) WHERE draft_retained_bytes IS NOT NULL;
CREATE INDEX idx_draft_reply_owner_expiry
  ON idempotency_records(draft_owner_user_id,expires_at)
  WHERE draft_retained_bytes IS NOT NULL;
INSERT INTO schema_migrations(version,applied_at)
VALUES (47,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
