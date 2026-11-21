-- Up Migration

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) NOT NULL UNIQUE,
    auth_provider_id VARCHAR(255) UNIQUE,
    gender VARCHAR(10) NOT NULL DEFAULT 'male'
        CHECK (gender IN ('male', 'female')),
    role VARCHAR(20) NOT NULL DEFAULT 'user'
        CHECK (role IN ('user', 'admin')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_role ON users(role);

CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();


CREATE TABLE student_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,

    child_name VARCHAR(255) NOT NULL,

    child_age VARCHAR(10)
        CHECK (child_age IN ('0-1', '2', '3', '4', '5', '6+')),

    parent_relation VARCHAR(50)
        CHECK (
            parent_relation IN (
                'ولي الأمر',
                'جد/جدة',
                'قريب',
                'متخصص',
                'آخر'
            )
        ),

    goals JSONB NOT NULL DEFAULT '[]'::jsonb,
    study_plan JSONB NOT NULL DEFAULT '{}'::jsonb,
    onboarding_completed BOOLEAN NOT NULL DEFAULT false,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_student_profiles_user_id
    ON student_profiles(user_id);

CREATE TRIGGER trg_student_profiles_updated_at
    BEFORE UPDATE ON student_profiles
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();


CREATE TABLE progress (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    student_profile_id UUID NOT NULL UNIQUE
        REFERENCES student_profiles(id) ON DELETE CASCADE,

    current_level SMALLINT NOT NULL DEFAULT 1
        CHECK (current_level BETWEEN 1 AND 4),

    level1_progress JSONB NOT NULL DEFAULT '{}'::jsonb,
    level2_progress JSONB NOT NULL DEFAULT '{}'::jsonb,
    level3_progress JSONB NOT NULL DEFAULT '{}'::jsonb,
    level4_progress JSONB NOT NULL DEFAULT '{}'::jsonb,

    total_score INTEGER NOT NULL DEFAULT 0,
    badges JSONB NOT NULL DEFAULT '[]'::jsonb,

    language_preference VARCHAR(10) NOT NULL DEFAULT 'both'
        CHECK (language_preference IN ('ar', 'en', 'both')),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_progress_updated_at
    BEFORE UPDATE ON progress
    FOR EACH ROW
    EXECUTE FUNCTION set_updated_at();


CREATE TABLE recordings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    student_profile_id UUID NOT NULL
        REFERENCES student_profiles(id) ON DELETE CASCADE,

    level SMALLINT NOT NULL
        CHECK (level BETWEEN 1 AND 4),

    exercise_type VARCHAR(20) NOT NULL
        CHECK (exercise_type IN ('word', 'sentence', 'story')),

    target_text TEXT NOT NULL,
    audio_file_url TEXT,

    ai_feedback JSONB NOT NULL DEFAULT '{}'::jsonb,

    attempts INTEGER NOT NULL DEFAULT 1,
    success BOOLEAN NOT NULL DEFAULT false,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_recordings_student_profile_id
    ON recordings(student_profile_id);

CREATE INDEX idx_recordings_level_exercise
    ON recordings(level, exercise_type);

CREATE INDEX idx_recordings_created_at
    ON recordings(created_at DESC);


CREATE TABLE word_references (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    word_text VARCHAR(255) NOT NULL,
    category VARCHAR(100) NOT NULL,
    difficulty VARCHAR(50),
    image_url TEXT,
    row_number INTEGER,

    UNIQUE (word_text, category)
);

CREATE INDEX idx_word_references_category
    ON word_references(category);

CREATE INDEX idx_word_references_word_text
    ON word_references(word_text);


CREATE TABLE audio_cache (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    text TEXT NOT NULL,
    language VARCHAR(5) NOT NULL
        CHECK (language IN ('ar', 'en')),

    file_url TEXT NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE (text, language)
);


-- Down Migration

DROP TABLE IF EXISTS audio_cache;
DROP TABLE IF EXISTS word_references;
DROP TABLE IF EXISTS recordings;
DROP TABLE IF EXISTS progress;
DROP TABLE IF EXISTS student_profiles;
DROP TABLE IF EXISTS users;

DROP FUNCTION IF EXISTS set_updated_at();