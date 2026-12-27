BEGIN IMMEDIATE;
-- Keep the claim generation across deferred container cleanup and worker restarts.
ALTER TABLE job_preview_requests ADD COLUMN lockdown_generation TEXT NOT NULL DEFAULT '';
ALTER TABLE job_preview_variants ADD COLUMN lockdown_generation TEXT NOT NULL DEFAULT '';
ALTER TABLE pdf_inspections ADD COLUMN lockdown_generation TEXT NOT NULL DEFAULT '';
ALTER TABLE document_probes ADD COLUMN lockdown_generation TEXT NOT NULL DEFAULT '';
INSERT INTO schema_migrations(version,applied_at)
VALUES (52,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
