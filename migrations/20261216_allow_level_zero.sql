BEGIN;

ALTER TABLE progress
  ALTER COLUMN current_level SET DEFAULT 0;

ALTER TABLE progress
  DROP CONSTRAINT IF EXISTS progress_current_level_check;

ALTER TABLE progress
  ADD CONSTRAINT progress_current_level_check
  CHECK (current_level BETWEEN 0 AND 10);

COMMIT;
