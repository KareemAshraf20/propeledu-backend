-- Up Migration

ALTER TABLE care_workspaces
  ADD COLUMN IF NOT EXISTS join_code VARCHAR(13);

UPDATE care_workspaces
SET join_code = 'PE-' || UPPER(ENCODE(gen_random_bytes(5), 'hex'))
WHERE join_code IS NULL;

ALTER TABLE care_workspaces
  ALTER COLUMN join_code
  SET DEFAULT ('PE-' || UPPER(ENCODE(gen_random_bytes(5), 'hex')));

ALTER TABLE care_workspaces
  ALTER COLUMN join_code SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS care_workspaces_join_code_uidx
  ON care_workspaces(join_code);

ALTER TABLE care_workspaces
  DROP CONSTRAINT IF EXISTS care_workspaces_join_code_format;

ALTER TABLE care_workspaces
  ADD CONSTRAINT care_workspaces_join_code_format
  CHECK (join_code ~ '^PE-[0-9A-F]{10}$');


-- Down Migration

DROP INDEX IF EXISTS care_workspaces_join_code_uidx;

ALTER TABLE care_workspaces
  DROP CONSTRAINT IF EXISTS care_workspaces_join_code_format;

ALTER TABLE care_workspaces
  DROP COLUMN IF EXISTS join_code;
