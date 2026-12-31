import { pool } from "../db.js";
import { forbidden, notFound } from "../utils/AppError.js";
import { individualLearningPolicy } from "./freeAnimalPolicy.js";

export const enforced = () => process.env.CARE_ACCESS_ENFORCED === "true";

export function validPackage(e) {
  return !!e && (!e.expires_at || new Date(e.expires_at).getTime() > Date.now());
}

// Assignment history is for audit only, never a source of authorization.
function activeTeacherAccess(row) {
  return row.member_role === "teacher" &&
    !!row.workspace_active &&
    !!row.assignment_active &&
    row.status === "active" &&
    !!row.specialist_enabled &&
    validPackage(row);
}

export function workspaceForUser(user, workspace) {
  if (user.role === "admin" || workspace.member_role === "manager") return workspace;
  const { join_code, ...visible } = workspace;
  return visible;
}

export async function workspaceAccess(user, id, manage = false, db = pool) {
  const { rows } = await db.query(
    `SELECT w.*,m.role AS member_role FROM care_workspaces w
 LEFT JOIN care_members m ON m.workspace_id=w.id AND m.user_id=$2 AND m.active WHERE w.id=$1`,
    [id, user.id],
  );
  const w = rows[0];
  if (!w || (!w.member_role && user.role !== "admin"))
    throw forbidden("لا تملك صلاحية دخول هذه الجهة");
  if (!w.active && user.role !== "admin")
    throw forbidden("حساب الجهة موقوف من الإدارة");
  if (manage && w.member_role !== "manager" && user.role !== "admin")
    throw forbidden("هذه العملية لمسؤول الجهة فقط");
  return workspaceForUser(user, w);
}

export async function studentAccess(
  user,
  id,
  { write = false, manage = false, db = pool } = {},
) {
  const { rows } = await db.query(
    `SELECT c.*,s.child_name,s.child_age,s.user_id,w.name AS workspace_name,w.kind AS workspace_kind,w.active AS workspace_active,
 m.role AS member_role,e.specialist_enabled,e.expires_at,
 (st.id IS NOT NULL) AS assignment_active
 FROM care_students c JOIN student_profiles s ON s.id=c.student_id JOIN care_workspaces w ON w.id=c.workspace_id
 LEFT JOIN care_members m ON m.workspace_id=c.workspace_id AND m.user_id=$2 AND m.active
 LEFT JOIN care_entitlements e ON e.student_id=c.student_id
 LEFT JOIN care_student_teachers st ON st.student_id=c.student_id AND st.workspace_id=c.workspace_id AND st.teacher_id=$2 AND st.active
 WHERE c.student_id=$1`,
    [id, user.id],
  );
  const c = rows[0];
  if (!c) throw notFound("ملف المتابعة");

  const admin = user.role === "admin";
  const guardian = c.user_id === user.id;
  const manager = c.member_role === "manager" && c.workspace_active;
  const teacher = activeTeacherAccess(c);

  if (!admin && !guardian && !manager && !teacher)
    throw forbidden("هذا الطفل غير متاح لحسابك");

  // Pending link reveals no existing progress or personal details to staff.
  if (c.status === "pending" && !admin && !guardian)
    throw forbidden("في انتظار موافقة ولي الأمر");

  if (manage && !admin && !manager)
    throw forbidden("إدارة بيانات الطفل لمسؤول الجهة");

  if (write) {
    if (!admin && !manager && !teacher)
      throw forbidden("تعديل الخطة متاح لفريق التدريب المكلّف حالياً فقط");
    if (c.status !== "active") throw forbidden("فعّل ملف الطفل أولاً");
    if (!c.specialist_enabled || !validPackage(c))
      throw forbidden("باقة المتابعة مع الأخصائي غير مفعلة أو انتهت");
  }

  return {
    ...c,
    permissions: {
      manage: admin || manager,
      write:
        (admin || manager || teacher) &&
        c.status === "active" &&
        !!c.specialist_enabled &&
        validPackage(c),
      guardian,
      admin,
      historical_teacher: false,
      assigned_teacher: teacher,
    },
  };
}

export async function learningAccess(user, id, db = pool) {
  const { rows } = await db.query(
    `SELECT
     s.user_id,
     e.allowed_levels,
     e.ai_enabled,
     e.specialist_enabled,
     e.expires_at,
     c.enabled_levels,
     c.status,
     c.workspace_id,
     w.active AS workspace_active,
     m.role AS member_role,
     (st.id IS NOT NULL) AS assignment_active
   FROM student_profiles s
   LEFT JOIN care_students c
     ON c.student_id = s.id
   LEFT JOIN care_workspaces w
     ON w.id = c.workspace_id
   LEFT JOIN care_members m
     ON m.workspace_id = c.workspace_id
    AND m.user_id = $2
    AND m.active
   LEFT JOIN care_entitlements e
     ON e.student_id = s.id
   LEFT JOIN care_student_teachers st
     ON st.student_id = s.id
    AND st.workspace_id = c.workspace_id
    AND st.teacher_id = $2
    AND st.active
   WHERE s.id = $1`,
    [id, user.id],
  );
  const r = rows[0];
  if (!r) throw notFound("ملف الطفل");

  const owner = r.user_id === user.id;
  const admin = user.role === "admin";
  const manager = r.member_role === "manager" && r.workspace_active;
  const teacher = activeTeacherAccess(r);

  if (!owner && !admin && !manager && !teacher)
    throw forbidden("هذا الملف ليس متاحاً لحسابك");

  if (r.status === "pending" && !owner && !admin)
    throw forbidden("في انتظار موافقة ولي الأمر");

  const paid = validPackage(r) && Array.isArray(r.allowed_levels);
  const delegatedStaff = !owner && !admin && (manager || teacher);
  const individual = individualLearningPolicy(r, {
    owner,
    delegated: delegatedStaff,
    enabled: enforced() && process.env.CARE_FREE_ACCESS_ENABLED === "true",
  });
  if (individual) {
    return { ...individual, enforced: true, delegated: false, owner };
  }
  const specialistAllowed = !delegatedStaff || !!r.specialist_enabled;
  const administrative = paid && specialistAllowed ? r.allowed_levels : [];
  const active = r.status === "active";
  const enabled = Array.isArray(r.enabled_levels) ? r.enabled_levels : [];
  const levels = active ? administrative.filter((x) => enabled.includes(x)) : [];

  return {
    enforced: enforced(),
    access_mode: "workspace_or_legacy",
    partial_levels: [],
    free_groups: [],
    allowed_levels: levels,
    paid_levels: administrative,
    ai_enabled: active && paid && !!r.ai_enabled && specialistAllowed,
    specialist_enabled: active && paid && !!r.specialist_enabled,
    expires_at: r.expires_at,
    status: r.status || null,
    delegated: delegatedStaff,
    assigned_teacher: teacher,
    owner,
  };
}

export async function requireLearning(user, id, level, { ai = false } = {}) {
  if (!enforced() || user.role === "admin") return;
  const a = await learningAccess(user, id);
  if (
    (a.status && a.status !== "active") ||
    (level != null && !a.allowed_levels.includes(level)) ||
    (ai && !a.ai_enabled)
  )
    throw forbidden(
      "النشاط غير متاح في باقة الطفل أو مقفول من المسؤول عن التدريب",
    );
}

export async function audit(db, user, student, action, details = {}) {
  await db.query(
    "INSERT INTO care_audit(actor_id,student_id,action,details) VALUES($1,$2,$3,$4)",
    [user.id, student, action, JSON.stringify(details)],
  );
}
