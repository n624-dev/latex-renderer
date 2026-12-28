BEGIN IMMEDIATE;

-- Follow the existing deletion claim through retries, including a restart
-- between the deadline change and durable collection.
ALTER TABLE jobs ADD COLUMN reviewed_cleanup TEXT;
ALTER TABLE sources ADD COLUMN reviewed_cleanup TEXT;
CREATE INDEX idx_pdf_review_job ON project_pdf_reviews(job_id);
CREATE INDEX idx_source_refs_source ON source_refs(source_id,expires_at);

-- A later admission may extend a Source deadline. Its eventual
-- collection no longer belongs to the earlier review.
CREATE TRIGGER supersede_reviewed_source_cleanup AFTER UPDATE OF render_retained_until ON sources
WHEN OLD.reviewed_cleanup IS NOT NULL AND NEW.render_retained_until>OLD.render_retained_until
BEGIN
  UPDATE sources SET reviewed_cleanup=NULL WHERE id=NEW.id;
END;

INSERT INTO schema_migrations(version,applied_at)
VALUES (60,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
