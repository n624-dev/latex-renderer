BEGIN IMMEDIATE;

-- Keep the 32 KiB predicate identical to the scheduled cleanup query.
CREATE INDEX idx_pdf_source_maps_oversized_paths ON pdf_source_maps(artifact_id)
WHERE octet_length(paths_json)>32768;

-- Clear legacy lists before they can count toward quota at render admission.
UPDATE pdf_source_maps SET paths_json=NULL WHERE octet_length(paths_json)>32768;

INSERT INTO schema_migrations(version,applied_at)
VALUES (46,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
