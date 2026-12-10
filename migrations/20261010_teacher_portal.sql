-- Up Migration

SELECT pg_advisory_xact_lock(20261010);
-- Additive compatibility upgrade for the supplied four-level schema.
ALTER TABLE progress ADD COLUMN IF NOT EXISTS level5_progress jsonb NOT NULL DEFAULT '{}';
ALTER TABLE progress ADD COLUMN IF NOT EXISTS level6_progress jsonb NOT NULL DEFAULT '{}';
ALTER TABLE progress ADD COLUMN IF NOT EXISTS level7_progress jsonb NOT NULL DEFAULT '{}';
ALTER TABLE progress ADD COLUMN IF NOT EXISTS level8_progress jsonb NOT NULL DEFAULT '{}';
ALTER TABLE progress ADD COLUMN IF NOT EXISTS level9_progress jsonb NOT NULL DEFAULT '{}';
ALTER TABLE progress ADD COLUMN IF NOT EXISTS level10_progress jsonb NOT NULL DEFAULT '{}';
ALTER TABLE progress DROP CONSTRAINT IF EXISTS progress_current_level_check;
ALTER TABLE progress ADD CONSTRAINT progress_current_level_check CHECK (current_level BETWEEN 1 AND 10);
ALTER TABLE recordings DROP CONSTRAINT IF EXISTS recordings_level_check;
ALTER TABLE recordings ADD CONSTRAINT recordings_level_check CHECK (level BETWEEN 0 AND 10);
ALTER TABLE student_profiles DROP CONSTRAINT IF EXISTS student_profiles_child_age_check;
ALTER TABLE student_profiles ADD CONSTRAINT student_profiles_child_age_check CHECK (child_age IN ('0-1','2','3','4','5','6','6+'));
CREATE TABLE IF NOT EXISTS care_workspaces (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name varchar(160) NOT NULL,
 kind text NOT NULL CHECK (kind IN ('center','school','nursery','specialist')),
 active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS care_members (
 workspace_id uuid NOT NULL REFERENCES care_workspaces(id), user_id uuid NOT NULL REFERENCES users(id),
 role text NOT NULL CHECK (role IN ('manager','teacher')), active boolean NOT NULL DEFAULT true,
 PRIMARY KEY (workspace_id,user_id)
);
CREATE TABLE IF NOT EXISTS care_students (
 student_id uuid PRIMARY KEY REFERENCES student_profiles(id) ON DELETE CASCADE,
 workspace_id uuid NOT NULL REFERENCES care_workspaces(id), teacher_id uuid REFERENCES users(id),
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','archived')),
 birth_date date, diagnosis text NOT NULL DEFAULT '', iq_note varchar(160) NOT NULL DEFAULT '',
 education varchar(160) NOT NULL DEFAULT '', enabled_levels integer[] NOT NULL DEFAULT '{}',
 consent_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (enabled_levels <@ ARRAY[0,1,2,3,4,5,6,7,8,9,10])
);
CREATE INDEX IF NOT EXISTS care_students_workspace_idx ON care_students(workspace_id,status);
CREATE INDEX IF NOT EXISTS care_students_teacher_idx ON care_students(teacher_id);
CREATE TABLE IF NOT EXISTS care_entitlements (
 student_id uuid PRIMARY KEY REFERENCES student_profiles(id) ON DELETE CASCADE,
 allowed_levels integer[] NOT NULL DEFAULT '{}', ai_enabled boolean NOT NULL DEFAULT false,
 specialist_enabled boolean NOT NULL DEFAULT false, expires_at timestamptz,
 reference varchar(200) NOT NULL, updated_by uuid NOT NULL REFERENCES users(id),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (allowed_levels <@ ARRAY[0,1,2,3,4,5,6,7,8,9,10])
);
CREATE TABLE IF NOT EXISTS care_plans (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), student_id uuid NOT NULL REFERENCES care_students(student_id),
 title varchar(160) NOT NULL, starts_on date NOT NULL, ends_on date,
 status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
 created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (ends_on IS NULL OR ends_on >= starts_on)
);
CREATE TABLE IF NOT EXISTS care_goals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), plan_id uuid NOT NULL REFERENCES care_plans(id),
 catalog_id varchar(100) NOT NULL, title varchar(300) NOT NULL, level integer NOT NULL CHECK (level BETWEEN 0 AND 10),
 target_text varchar(300) NOT NULL DEFAULT '', criteria varchar(1000) NOT NULL,
 status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','completed','mastered')),
 evidence text NOT NULL DEFAULT '', updated_by uuid NOT NULL REFERENCES users(id), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS care_goals_plan_idx ON care_goals(plan_id);
CREATE TABLE IF NOT EXISTS care_notes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), student_id uuid NOT NULL REFERENCES care_students(student_id),
 author_id uuid NOT NULL REFERENCES users(id), text text NOT NULL,
 visibility text NOT NULL CHECK (visibility IN ('family','staff')),
 session_date date NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS care_notes_student_idx ON care_notes(student_id,created_at);
CREATE TABLE IF NOT EXISTS care_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), student_id uuid NOT NULL REFERENCES care_students(student_id),
 author_id uuid NOT NULL REFERENCES users(id), snapshot jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS care_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id uuid REFERENCES users(id),
 student_id uuid, action varchar(100) NOT NULL, details jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now()
);
