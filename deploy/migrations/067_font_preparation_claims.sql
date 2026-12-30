PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;

-- A preparation is spent even after its temporary quota hold ends.
CREATE TABLE font_preparation_claims (
  preparation_hash TEXT PRIMARY KEY CHECK(length(preparation_hash)=64 AND preparation_hash NOT GLOB '*[^0-9a-f]*'),
  plan_hash TEXT NOT NULL CHECK(length(plan_hash)=64 AND plan_hash NOT GLOB '*[^0-9a-f]*'),
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  reserved_bytes INTEGER NOT NULL CHECK(reserved_bytes BETWEEN 1 AND 9007199254740991),
  lockdown_generation TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  released INTEGER NOT NULL DEFAULT 0 CHECK(released IN (0,1)),
  exchanged INTEGER NOT NULL DEFAULT 0 CHECK(exchanged IN (0,1) AND exchanged<=released),
  dispatched INTEGER NOT NULL DEFAULT 0 CHECK(dispatched IN (0,1))
) STRICT;
CREATE INDEX idx_font_preparation_pending ON font_preparation_claims(expires_at,owner_user_id)
  WHERE released=0;

-- Stable service identity, fresh epoch per start. Only the original
-- in-memory continuation can consume a submitted inspection.
CREATE TABLE font_preparation_epochs (
  api_id TEXT PRIMARY KEY CHECK(length(api_id)>0),
  epoch TEXT NOT NULL CHECK(length(epoch)=36)
) STRICT;

CREATE TABLE font_preparation_approvals (
  preparation_hash TEXT PRIMARY KEY REFERENCES font_preparation_claims(preparation_hash),
  api_id TEXT NOT NULL REFERENCES font_preparation_epochs(api_id),
  epoch TEXT NOT NULL CHECK(length(epoch)=36),
  binding_hash TEXT NOT NULL CHECK(length(binding_hash)=64 AND binding_hash NOT GLOB '*[^0-9a-f]*'),
  deadline INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at<=deadline),
  state TEXT NOT NULL CHECK(state IN ('pending','running','inspected','consumed','revoked')),
  result_hash TEXT CHECK(length(result_hash)=64 AND result_hash NOT GLOB '*[^0-9a-f]*'),
  CHECK((state='inspected')=(result_hash IS NOT NULL))
) STRICT;
CREATE INDEX idx_font_preparation_live ON font_preparation_approvals(api_id)
  WHERE state IN ('pending','running','inspected');

-- Only a committed private registration has a row here. The external
-- operation and request are independent of the disposable Worker request.
CREATE TABLE font_preparation_commits (
  preparation_hash TEXT PRIMARY KEY REFERENCES font_preparation_approvals(preparation_hash),
  operation_hash TEXT NOT NULL UNIQUE CHECK(length(operation_hash)=64),
  request_hash TEXT NOT NULL UNIQUE CHECK(length(request_hash)=64),
  binding_hash TEXT NOT NULL CHECK(length(binding_hash)=64),
  reference_hash TEXT UNIQUE CHECK(length(reference_hash)=64),
  local_receipt TEXT CHECK(json_valid(local_receipt)),
  CHECK((reference_hash IS NULL)=(local_receipt IS NULL))
) STRICT;

-- Waiting for a lease conveys no inspection authority. Deleting the
-- rendezvous leaves the single-use marker on the exchanged claim.
CREATE TABLE font_preparation_dispatches (
  preparation_hash TEXT PRIMARY KEY REFERENCES font_preparation_claims(preparation_hash),
  request_id TEXT NOT NULL UNIQUE CHECK(length(request_id)=36),
  api_id TEXT NOT NULL REFERENCES font_preparation_epochs(api_id),
  epoch TEXT NOT NULL CHECK(length(epoch)=36),
  generation TEXT NOT NULL CHECK(length(generation)=64),
  deadline INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at<=deadline),
  request_json TEXT NOT NULL CHECK(length(CAST(request_json AS BLOB))<=8192 AND json_valid(request_json)),
  request_hash TEXT NOT NULL CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  worker_id TEXT CHECK(length(worker_id) BETWEEN 1 AND 128),
  lease_id TEXT UNIQUE CHECK(length(lease_id)=36),
  session_binding TEXT CHECK(length(session_binding)=64 AND session_binding NOT GLOB '*[^0-9a-f]*'),
  session_expires_at INTEGER CHECK(session_expires_at>0 AND session_expires_at<=deadline),
  -- Only the short-lived receipt travels back. The approval pins its digest.
  result_id TEXT UNIQUE CHECK(result_id IS NULL OR
    (lease_id IS NOT NULL AND length(CAST(result_id AS BLOB))=36 AND length(replace(result_id,'-',''))=32
     AND result_id NOT GLOB '*[^0-9a-f-]*'
     AND result_id GLOB '????????-????-4???-[89ab]???-????????????')),
  CHECK((session_binding IS NULL)=(session_expires_at IS NULL)),
  CHECK((worker_id IS NULL)=(lease_id IS NULL))
) STRICT;
CREATE INDEX idx_font_preparation_dispatch_expiry ON font_preparation_dispatches(expires_at);

CREATE TRIGGER single_font_preparation_lease
BEFORE UPDATE OF worker_id,lease_id ON font_preparation_dispatches
WHEN OLD.lease_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT,'Font lease already presented');
END;

CREATE TRIGGER expire_font_preparation_dispatches
AFTER UPDATE OF epoch ON font_preparation_epochs WHEN OLD.epoch<>NEW.epoch
BEGIN
  DELETE FROM font_preparation_dispatches WHERE api_id=OLD.api_id AND epoch=OLD.epoch;
END;

-- Cancellation, expiry and restore also invalidate a submitted result.
CREATE TRIGGER revoke_font_preparation_dispatch
AFTER DELETE ON font_preparation_dispatches
BEGIN
  UPDATE font_preparation_approvals SET state='revoked', result_hash=NULL
   WHERE preparation_hash=OLD.preparation_hash AND state IN ('pending','running','inspected');
END;

INSERT INTO schema_migrations(version,applied_at)
VALUES (67,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
