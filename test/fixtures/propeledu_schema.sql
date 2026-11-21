-- =====================================================================
-- PropelEdu Database Schema
-- PostgreSQL (Google Cloud SQL)
-- Migrated from Base44 entities: User, StudentProfile, Progress,
-- Recording, WordReference, AudioCache
-- =====================================================================

-- ---------------------------------------------------------------------
-- Extensions
-- ---------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;      -- for gen_random_uuid()

-- ---------------------------------------------------------------------
-- Helper: generic trigger to auto-update updated_at
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- =====================================================================
-- 1) users
--    Base44 entity: User
--    The parent/guardian account that owns one or more student profiles.
--    auth_provider_id holds the Firebase Auth (or other IdP) UID.
-- =====================================================================
CREATE TABLE users (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email               VARCHAR(255) NOT NULL UNIQUE,
    auth_provider_id    VARCHAR(255) UNIQUE,          -- Firebase UID / external IdP id
    gender              VARCHAR(10)  NOT NULL DEFAULT 'male'
                             CHECK (gender IN ('male', 'female')),
    role                VARCHAR(20)  NOT NULL DEFAULT 'user'
                             CHECK (role IN ('user', 'admin')),
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_role  ON users(role);

CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =====================================================================
-- 2) student_profiles
--    Base44 entity: StudentProfile
--    The child being taught. One parent (user) can have many children.
-- =====================================================================
CREATE TABLE student_profiles (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,

    child_name             VARCHAR(255) NOT NULL,
    child_age              VARCHAR(10)
                                CHECK (child_age IN ('0-1','2','3','4','5','6+')),
    parent_relation        VARCHAR(50)
                                CHECK (parent_relation IN
                                    ('ولي الأمر', 'جد/جدة', 'قريب', 'متخصص', 'آخر')),

    goals                  JSONB NOT NULL DEFAULT '[]'::jsonb,       -- array of strings

    -- study_plan: { days_per_week, minutes_per_day, selected_levels[], start_date }
    study_plan             JSONB NOT NULL DEFAULT '{}'::jsonb,

    onboarding_completed   BOOLEAN NOT NULL DEFAULT false,

    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_student_profiles_user_id ON student_profiles(user_id);

CREATE TRIGGER trg_student_profiles_updated_at
    BEFORE UPDATE ON student_profiles
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =====================================================================
-- 3) progress
--    Base44 entity: Progress
--    One-to-one with student_profiles: a single running progress record
--    per child, holding per-level progress as flexible JSONB blocks
--    (mirrors the nested objects level1_progress .. level4_progress).
-- =====================================================================
CREATE TABLE progress (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    student_profile_id     UUID NOT NULL UNIQUE
                                REFERENCES student_profiles(id) ON DELETE CASCADE,

    current_level          SMALLINT NOT NULL DEFAULT 1
                                CHECK (current_level BETWEEN 1 AND 4),

    -- { completed_categories[], completed_words[], total_words_learned }
    level1_progress        JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- { completed_sentences[], total_sentences_learned }
    level2_progress        JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- { completed_sentences[], total_sentences_learned }
    level3_progress        JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- { completed_stories[], total_stories_completed }
    level4_progress        JSONB NOT NULL DEFAULT '{}'::jsonb,

    total_score             INTEGER NOT NULL DEFAULT 0,
    badges                   JSONB NOT NULL DEFAULT '[]'::jsonb,     -- array of badge codes
    language_preference      VARCHAR(10) NOT NULL DEFAULT 'both'
                                CHECK (language_preference IN ('ar','en','both')),

    updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_progress_updated_at
    BEFORE UPDATE ON progress
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =====================================================================
-- 4) recordings
--    Base44 entity: Recording
--    Every pronunciation attempt: audio, target text, AI feedback.
-- =====================================================================
CREATE TABLE recordings (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    student_profile_id  UUID NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,

    level                SMALLINT NOT NULL CHECK (level BETWEEN 1 AND 4),
    exercise_type        VARCHAR(20) NOT NULL
                              CHECK (exercise_type IN ('word','sentence','story')),
    target_text          TEXT NOT NULL,
    audio_file_url       TEXT,

    -- { score, accuracy, feedback_text, suggestions[] }
    ai_feedback          JSONB NOT NULL DEFAULT '{}'::jsonb,

    attempts             INTEGER NOT NULL DEFAULT 1,
    success              BOOLEAN NOT NULL DEFAULT false,

    created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_recordings_student_profile_id ON recordings(student_profile_id);
CREATE INDEX idx_recordings_level_exercise     ON recordings(level, exercise_type);
CREATE INDEX idx_recordings_created_at         ON recordings(created_at DESC);

-- =====================================================================
-- 5) word_references
--    Base44 entity: WordReference
--    Static/curated lookup table of teachable words (seeded from CSV).
-- =====================================================================
CREATE TABLE word_references (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    word_text     VARCHAR(255) NOT NULL,
    category      VARCHAR(100) NOT NULL,
    difficulty    VARCHAR(50),
    image_url     TEXT,
    row_number    INTEGER,                 -- original source-file row, for ordering/import traceability

    UNIQUE (word_text, category)
);

CREATE INDEX idx_word_references_category ON word_references(category);
CREATE INDEX idx_word_references_word_text ON word_references(word_text);

-- =====================================================================
-- 6) audio_cache
--    Base44 entity: AudioCache
--    Cache of previously generated TTS audio, keyed by (text, language).
-- =====================================================================
CREATE TABLE audio_cache (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    text          TEXT NOT NULL,
    language      VARCHAR(5) NOT NULL CHECK (language IN ('ar','en')),
    file_url      TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE (text, language)
);

-- =====================================================================
-- Notes for the migration team
-- =====================================================================
-- 1. Base44's `Recording.student_email` is replaced here by a proper
--    foreign key `recordings.student_profile_id`. During data migration,
--    resolve each historic email to its matching student_profiles.id
--    (join through users.email -> student_profiles.user_id).
--
-- 2. All JSONB columns intentionally preserve the original nested-object
--    shape from Base44 so existing frontend code that reads
--    progress.level1_progress.completed_words, etc. needs no reshaping
--    on the client side -- only the data-fetching layer changes.
--
-- 3. Recommended future normalization (optional, not required for v1):
--    - Split `goals` and `badges` into their own tables if you need to
--      query/aggregate across them (e.g. "how many students earned
--      badge X").
--    - Split `level*_progress.completed_words/sentences/stories` into a
--      `progress_items` table if per-item timestamps become necessary.
-- =====================================================================
