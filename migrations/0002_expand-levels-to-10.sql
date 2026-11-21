-- Up Migration

-- Allow the platform to track levels 1 through 10.
ALTER TABLE progress
    DROP CONSTRAINT IF EXISTS progress_current_level_check;

ALTER TABLE progress
    ADD CONSTRAINT progress_current_level_check
    CHECK (current_level BETWEEN 1 AND 10);


ALTER TABLE recordings
    DROP CONSTRAINT IF EXISTS recordings_level_check;

ALTER TABLE recordings
    ADD CONSTRAINT recordings_level_check
    CHECK (level BETWEEN 1 AND 10);


-- Add progress storage for levels 5 through 10.
ALTER TABLE progress
    ADD COLUMN IF NOT EXISTS level5_progress JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS level6_progress JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS level7_progress JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS level8_progress JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS level9_progress JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS level10_progress JSONB NOT NULL DEFAULT '{}'::jsonb;


-- Down Migration

ALTER TABLE progress
    DROP COLUMN IF EXISTS level10_progress,
    DROP COLUMN IF EXISTS level9_progress,
    DROP COLUMN IF EXISTS level8_progress,
    DROP COLUMN IF EXISTS level7_progress,
    DROP COLUMN IF EXISTS level6_progress,
    DROP COLUMN IF EXISTS level5_progress;


ALTER TABLE progress
    DROP CONSTRAINT IF EXISTS progress_current_level_check;

ALTER TABLE progress
    ADD CONSTRAINT progress_current_level_check
    CHECK (current_level BETWEEN 1 AND 4);


ALTER TABLE recordings
    DROP CONSTRAINT IF EXISTS recordings_level_check;

ALTER TABLE recordings
    ADD CONSTRAINT recordings_level_check
    CHECK (level BETWEEN 1 AND 4);