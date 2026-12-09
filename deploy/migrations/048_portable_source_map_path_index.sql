BEGIN IMMEDIATE;

-- octet_length() needs SQLite 3.43. The sqlite3 command on Debian 12 (3.40)
-- fails integrity checks on a schema that uses it. Keep the 32 KiB predicate
-- identical to the scheduled cleanup query so SQLite still uses this index.
DROP INDEX IF EXISTS idx_pdf_source_maps_oversized_paths;
CREATE INDEX idx_pdf_source_maps_oversized_paths ON pdf_source_maps(artifact_id)
WHERE length(CAST(paths_json AS BLOB))>32768;

INSERT INTO schema_migrations(version,applied_at)
VALUES (48,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
