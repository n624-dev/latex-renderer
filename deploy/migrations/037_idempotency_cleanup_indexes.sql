BEGIN IMMEDIATE;
CREATE INDEX idx_idempotency_remote_render_created_at ON idempotency_records(created_at)
WHERE actor_type='oauth' AND operation IN ('remote_mcp.create_render', 'remote_mcp.render_project_revision', 'remote_mcp.retry_render');
CREATE INDEX idx_idempotency_other_expires_at ON idempotency_records(expires_at)
WHERE NOT (actor_type='oauth' AND operation IN ('remote_mcp.create_render', 'remote_mcp.render_project_revision', 'remote_mcp.retry_render'));
CREATE INDEX idx_idempotency_resource_id ON idempotency_records(resource_id);
INSERT INTO schema_migrations(version,applied_at)
VALUES (37,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
