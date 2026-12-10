-- Up Migration

SELECT pg_advisory_xact_lock(20261013);

ALTER TABLE care_entitlements
  ADD COLUMN IF NOT EXISTS package_type text NOT NULL DEFAULT 'custom',
  ADD COLUMN IF NOT EXISTS session_credits_total integer NOT NULL DEFAULT 0;

ALTER TABLE care_entitlements DROP CONSTRAINT IF EXISTS care_entitlements_package_type_check;
ALTER TABLE care_entitlements ADD CONSTRAINT care_entitlements_package_type_check
  CHECK (package_type IN ('ai','specialist','combined','custom'));
ALTER TABLE care_entitlements DROP CONSTRAINT IF EXISTS care_entitlements_session_credits_total_check;
ALTER TABLE care_entitlements ADD CONSTRAINT care_entitlements_session_credits_total_check
  CHECK (session_credits_total >= 0 AND session_credits_total <= 500);

CREATE TABLE IF NOT EXISTS care_student_teachers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES care_students(student_id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES care_workspaces(id) ON DELETE CASCADE,
  teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active boolean NOT NULL DEFAULT true,
  can_view_history boolean NOT NULL DEFAULT true,
  assigned_by uuid REFERENCES users(id),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  unassigned_at timestamptz,
  UNIQUE(student_id, teacher_id)
);
CREATE INDEX IF NOT EXISTS care_student_teachers_student_idx ON care_student_teachers(student_id,active);
CREATE INDEX IF NOT EXISTS care_student_teachers_teacher_idx ON care_student_teachers(teacher_id,active);

INSERT INTO care_student_teachers(student_id,workspace_id,teacher_id,active,assigned_by)
SELECT c.student_id,c.workspace_id,c.teacher_id,true,NULL
FROM care_students c
WHERE c.teacher_id IS NOT NULL
ON CONFLICT(student_id,teacher_id) DO UPDATE SET active=true,unassigned_at=NULL;

CREATE TABLE IF NOT EXISTS care_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES care_students(student_id) ON DELETE CASCADE,
  teacher_id uuid REFERENCES users(id),
  title varchar(160) NOT NULL DEFAULT 'جلسة تدريب',
  scheduled_at timestamptz NOT NULL,
  duration_minutes integer NOT NULL DEFAULT 45 CHECK (duration_minutes BETWEEN 15 AND 240),
  meeting_url text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','completed','cancelled','no_show')),
  notes text NOT NULL DEFAULT '',
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS care_sessions_student_idx ON care_sessions(student_id,scheduled_at DESC);
CREATE INDEX IF NOT EXISTS care_sessions_teacher_idx ON care_sessions(teacher_id,scheduled_at DESC);

CREATE TABLE IF NOT EXISTS care_milestones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  goal_id uuid NOT NULL REFERENCES care_goals(id) ON DELETE CASCADE,
  label varchar(300) NOT NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','completed','mastered')),
  evidence text NOT NULL DEFAULT '',
  updated_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS care_milestones_goal_idx ON care_milestones(goal_id,updated_at DESC);

CREATE TABLE IF NOT EXISTS care_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES care_students(student_id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id),
  audience text NOT NULL CHECK (audience IN ('family','staff')),
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS care_messages_student_idx ON care_messages(student_id,created_at DESC);
