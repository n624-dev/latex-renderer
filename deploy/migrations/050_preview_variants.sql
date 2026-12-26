BEGIN IMMEDIATE;
-- PNG pages requested with another DPI or pixel size. Default 150 DPI pages
-- stay in job_preview_requests; both tables form one conversion queue.
CREATE TABLE job_preview_variants (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES job_preview_documents(job_id) ON DELETE CASCADE,
  page INTEGER NOT NULL CHECK(page BETWEEN 1 AND 100),
  resolution_mode TEXT NOT NULL CHECK(resolution_mode IN ('dpi','longEdgePx','widthPx','heightPx')),
  resolution_value INTEGER NOT NULL CHECK(resolution_value>0),
  status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed')),
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt BETWEEN 0 AND 3),
  reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK(reserved_bytes>=0),
  pixel_width INTEGER CHECK(pixel_width>0),
  pixel_height INTEGER CHECK(pixel_height>0),
  lease_owner TEXT,
  lease_expires_at TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(job_id,page,resolution_mode,resolution_value)
);
CREATE INDEX idx_job_preview_variant_queue ON job_preview_variants(status,created_at,sequence);
INSERT INTO schema_migrations(version,applied_at)
VALUES (50,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
