BEGIN IMMEDIATE;

-- SQLite's length() stops at the first NUL, so the length CHECKs on these
-- columns could not reject a NUL after the first character. Applications now
-- reject NUL before writing; remove it from rows stored by older releases so
-- they can be copied into new revisions. replace() and text substr() also stop
-- at NUL, so split the UTF-8 bytes at each NUL byte instead. Removing NUL
-- exposes the text after it, so keep each value within its column's limit.
WITH RECURSIVE cleaned(id,kept,rest) AS (
  SELECT id,x'',CAST(display_name AS BLOB) FROM users
  WHERE instr(CAST(display_name AS BLOB),x'00')>0
  UNION ALL
  SELECT id,kept||substr(rest,1,instr(rest,x'00')-1),substr(rest,instr(rest,x'00')+1)
  FROM cleaned WHERE instr(rest,x'00')>0
)
UPDATE users
SET display_name=(SELECT substr(CAST(kept||rest AS TEXT),1,200) FROM cleaned
  WHERE cleaned.id=users.id AND instr(rest,x'00')=0)
WHERE id IN (SELECT id FROM cleaned);
WITH RECURSIVE cleaned(id,kept,rest) AS (
  SELECT id,x'',CAST(display_name AS BLOB) FROM projects
  WHERE instr(CAST(display_name AS BLOB),x'00')>0
  UNION ALL
  SELECT id,kept||substr(rest,1,instr(rest,x'00')-1),substr(rest,instr(rest,x'00')+1)
  FROM cleaned WHERE instr(rest,x'00')>0
)
UPDATE projects
SET display_name=(SELECT substr(CAST(kept||rest AS TEXT),1,200) FROM cleaned
  WHERE cleaned.id=projects.id AND instr(rest,x'00')=0)
WHERE id IN (SELECT id FROM cleaned);
WITH RECURSIVE cleaned(id,kept,rest) AS (
  SELECT id,x'',CAST(display_name AS BLOB) FROM project_revisions
  WHERE instr(CAST(display_name AS BLOB),x'00')>0
  UNION ALL
  SELECT id,kept||substr(rest,1,instr(rest,x'00')-1),substr(rest,instr(rest,x'00')+1)
  FROM cleaned WHERE instr(rest,x'00')>0
)
UPDATE project_revisions
SET display_name=(SELECT substr(CAST(kept||rest AS TEXT),1,200) FROM cleaned
  WHERE cleaned.id=project_revisions.id AND instr(rest,x'00')=0)
WHERE id IN (SELECT id FROM cleaned);
WITH RECURSIVE cleaned(id,kept,rest) AS (
  SELECT id,x'',CAST(original_filename AS BLOB) FROM project_revisions
  WHERE instr(CAST(original_filename AS BLOB),x'00')>0
  UNION ALL
  SELECT id,kept||substr(rest,1,instr(rest,x'00')-1),substr(rest,instr(rest,x'00')+1)
  FROM cleaned WHERE instr(rest,x'00')>0
)
UPDATE project_revisions
SET original_filename=(SELECT substr(CAST(kept||rest AS TEXT),1,240) FROM cleaned
  WHERE cleaned.id=project_revisions.id AND instr(rest,x'00')=0)
WHERE id IN (SELECT id FROM cleaned);

INSERT INTO schema_migrations(version,applied_at)
VALUES (49,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
COMMIT;
