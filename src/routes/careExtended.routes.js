import { Router } from "express";
import { z } from "zod";
import { pool, withTransaction } from "../db.js";
import { requireAuth, requireAdmin } from "../middleware/auth.js";
import { asyncHandler as ah } from "../utils/asyncHandler.js";
import { badRequest, forbidden, notFound } from "../utils/AppError.js";
import { studentAccess, validPackage, audit } from "../services/careAccess.js";

const router = Router();
router.use(requireAuth);
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
const uuid = z.string().uuid();
const text = (max = 500) => z.string().trim().min(1).max(max);
const parse = (schema, body) => {
  const r = schema.safeParse(body);
  if (!r.success) throw badRequest("راجع البيانات المطلوبة", r.error.flatten());
  return r.data;
};

function indicatorFromGoals(goals = []) {
  if (!goals.length) {
    return { key: "not_set", label: "لم يُحدد بعد", percent: 0, note: "أضف أهدافاً للخطة لعرض المؤشر التدريبي." };
  }
  const points = goals.reduce((sum, g) => sum + (g.status === "mastered" ? 1 : g.status === "completed" ? 0.75 : g.status === "in_progress" ? 0.35 : 0), 0);
  const percent = Math.round((points / goals.length) * 100);
  if (percent < 25) return { key: "intensive_support", label: "يحتاج دعماً مكثفاً", percent, note: "مؤشر تدريبي آلي غير تشخيصي." };
  if (percent < 50) return { key: "needs_support", label: "يحتاج دعماً", percent, note: "مؤشر تدريبي آلي غير تشخيصي." };
  if (percent < 75) return { key: "progressing", label: "يتقدم", percent, note: "مؤشر تدريبي آلي غير تشخيصي." };
  return { key: "strong_progress", label: "تقدم قوي", percent, note: "مؤشر تدريبي آلي غير تشخيصي." };
}

router.get("/students/:id/profile-lite", ah(async (req, res) => {
  const s = await studentAccess(req.user, req.params.id);
  const { rows } = await pool.query("SELECT * FROM student_profiles WHERE id=$1", [req.params.id]);
  if (!rows[0]) throw notFound("الطفل");
  res.json(rows[0]);
}));

router.get("/students/:id/extras", ah(async (req, res) => {
  const s = await studentAccess(req.user, req.params.id);
  const staff = s.permissions.manage || s.permissions.write || s.permissions.assigned_teacher || s.permissions.admin;
  const [entitlement, sessions, teachers, milestones, messages, goals] = await Promise.all([
    pool.query("SELECT package_type,session_credits_total,allowed_levels,ai_enabled,specialist_enabled,expires_at,reference FROM care_entitlements WHERE student_id=$1", [req.params.id]),
    pool.query(`SELECT cs.*,u.email AS teacher_email FROM care_sessions cs LEFT JOIN users u ON u.id=cs.teacher_id WHERE cs.student_id=$1 ORDER BY cs.scheduled_at DESC LIMIT 200`, [req.params.id]),
    pool.query(`SELECT st.*,u.email AS teacher_email FROM care_student_teachers st JOIN users u ON u.id=st.teacher_id WHERE st.student_id=$1 ORDER BY st.active DESC,st.assigned_at DESC`, [req.params.id]),
    pool.query(`SELECT m.*,g.title AS goal_title FROM care_milestones m JOIN care_goals g ON g.id=m.goal_id JOIN care_plans p ON p.id=g.plan_id WHERE p.student_id=$1 ORDER BY m.updated_at DESC`, [req.params.id]),
    pool.query(`SELECT msg.*,u.email AS author_email FROM care_messages msg JOIN users u ON u.id=msg.author_id WHERE msg.student_id=$1 AND ($2 OR msg.audience='family' OR msg.author_id=$3) ORDER BY msg.created_at DESC LIMIT 200`, [req.params.id, staff, req.user.id]),
    pool.query(`SELECT g.status FROM care_goals g JOIN care_plans p ON p.id=g.plan_id WHERE p.student_id=$1 AND p.status='active'`, [req.params.id]),
  ]);
  const completed = sessions.rows.filter((x) => x.status === "completed").length;
  const reserved = sessions.rows.filter((x) => ["scheduled", "completed"].includes(x.status)).length;
  const total = entitlement.rows[0]?.session_credits_total || 0;
  res.json({
    package: entitlement.rows[0] || null,
    sessions: sessions.rows,
    session_balance: { total, completed, reserved, remaining_to_book: Math.max(0, total - reserved), remaining_after_completed: Math.max(0, total - completed) },
    teachers: teachers.rows,
    milestones: milestones.rows,
    messages: messages.rows,
    training_indicator: indicatorFromGoals(goals.rows),
  });
}));

router.put("/students/:id/session-package", requireAdmin, ah(async (req, res) => {
  const b = parse(z.object({ session_credits_total: z.number().int().min(0).max(500), package_type: z.enum(["ai","specialist","combined","custom"]).default("custom") }), req.body);
  const { rows } = await pool.query("SELECT student_id FROM care_entitlements WHERE student_id=$1", [req.params.id]);
  if (!rows[0]) throw badRequest("فعّل باقة الطفل الأساسية أولاً");
  await pool.query("UPDATE care_entitlements SET session_credits_total=$2,package_type=$3,updated_by=$4,updated_at=now() WHERE student_id=$1", [req.params.id, b.session_credits_total, b.package_type, req.user.id]);
  await audit(pool, req.user, req.params.id, "package.sessions.updated", b);
  res.json({ success: true });
}));

router.post("/students/:id/teachers", ah(async (req, res) => {
  const b = parse(z.object({ teacher_id: uuid, active: z.boolean().default(true) }), req.body);
  await withTransaction(async (db) => {
    await db.query("SELECT id FROM student_profiles WHERE id=$1 FOR UPDATE", [req.params.id]);
    const s = await studentAccess(req.user, req.params.id, { manage: true, db });
    if (b.active && s.status !== "active") throw badRequest("فعّل ملف الطفل أولاً");
    const member = await db.query("SELECT user_id FROM care_members WHERE workspace_id=$1 AND user_id=$2 AND role='teacher' AND ($3 OR active)", [s.workspace_id, b.teacher_id, !b.active]);
    if (!member.rows[0]) throw badRequest("اختر معلماً من نفس الجهة");
    await db.query(`INSERT INTO care_student_teachers(student_id,workspace_id,teacher_id,active,can_view_history,assigned_by,assigned_at,unassigned_at)
      VALUES($1,$2,$3,$4,$4,$5,now(),CASE WHEN $4 THEN NULL ELSE now() END)
      ON CONFLICT(student_id,teacher_id) DO UPDATE SET workspace_id=EXCLUDED.workspace_id,active=$4,can_view_history=$4,assigned_by=$5,assigned_at=CASE WHEN $4 THEN now() ELSE care_student_teachers.assigned_at END,unassigned_at=CASE WHEN $4 THEN NULL ELSE now() END`,
      [req.params.id, s.workspace_id, b.teacher_id, b.active, req.user.id]);
    if (b.active) {
      await db.query("UPDATE care_students SET teacher_id=COALESCE(teacher_id,$2) WHERE student_id=$1", [req.params.id, b.teacher_id]);
    } else {
      await db.query(`UPDATE care_students SET teacher_id=(SELECT st.teacher_id FROM care_student_teachers st WHERE st.student_id=$1 AND st.workspace_id=$3 AND st.active ORDER BY st.assigned_at DESC LIMIT 1) WHERE student_id=$1 AND teacher_id=$2`, [req.params.id, b.teacher_id, s.workspace_id]);
    }
    await audit(db, req.user, req.params.id, b.active ? "teacher.assigned" : "teacher.unassigned", { teacher_id: b.teacher_id });
  });
  res.json({ success: true });
}));

router.post("/plans/:id/custom-goals", ah(async (req, res) => {
  const b = parse(z.object({ title: text(300), level: z.number().int().min(0).max(10), target_text: z.string().trim().max(300).default(""), criteria: text(1000) }), req.body);
  const { rows } = await pool.query("SELECT * FROM care_plans WHERE id=$1", [req.params.id]);
  const p = rows[0];
  if (!p) throw notFound("الخطة");
  if (p.status !== "active") throw badRequest("الخطة مؤرشفة");
  await studentAccess(req.user, p.student_id, { write: true });
  const e = await pool.query("SELECT * FROM care_entitlements WHERE student_id=$1", [p.student_id]);
  if (!validPackage(e.rows[0]) || !e.rows[0].allowed_levels.includes(b.level)) throw forbidden("الهدف خارج باقة الطفل");
  const inserted = await pool.query(`INSERT INTO care_goals(plan_id,catalog_id,title,level,target_text,criteria,updated_by) VALUES($1,'custom',$2,$3,$4,$5,$6) RETURNING *`, [p.id, b.title, b.level, b.target_text, b.criteria, req.user.id]);
  await audit(pool, req.user, p.student_id, "goal.custom.created", { goal_id: inserted.rows[0].id, level: b.level });
  res.status(201).json(inserted.rows[0]);
}));

router.post("/goals/:id/milestones", ah(async (req, res) => {
  const b = parse(z.object({ label: text(300) }), req.body);
  const { rows } = await pool.query("SELECT p.student_id,p.status FROM care_goals g JOIN care_plans p ON p.id=g.plan_id WHERE g.id=$1", [req.params.id]);
  if (!rows[0]) throw notFound("الهدف");
  await studentAccess(req.user, rows[0].student_id, { write: true });
  if (rows[0].status !== "active") throw badRequest("الخطة مؤرشفة");
  const created = await pool.query("INSERT INTO care_milestones(goal_id,label,updated_by) VALUES($1,$2,$3) RETURNING *", [req.params.id, b.label, req.user.id]);
  res.status(201).json(created.rows[0]);
}));

router.put("/milestones/:id", ah(async (req, res) => {
  const b = parse(z.object({ status: z.enum(["planned","completed","mastered"]), evidence: z.string().trim().max(2000).default("") }), req.body);
  const { rows } = await pool.query("SELECT p.student_id,p.status AS plan_status FROM care_milestones m JOIN care_goals g ON g.id=m.goal_id JOIN care_plans p ON p.id=g.plan_id WHERE m.id=$1", [req.params.id]);
  if (!rows[0]) throw notFound("البند");
  await studentAccess(req.user, rows[0].student_id, { write: true });
  if (rows[0].plan_status !== "active") throw badRequest("الخطة مؤرشفة");
  if (["completed","mastered"].includes(b.status) && !b.evidence) throw badRequest("اكتب ملاحظة قصيرة قبل اعتماد الإنجاز");
  await pool.query("UPDATE care_milestones SET status=$2,evidence=$3,updated_by=$4,updated_at=now() WHERE id=$1", [req.params.id, b.status, b.evidence, req.user.id]);
  res.json({ success: true });
}));

router.post("/students/:id/sessions", ah(async (req, res) => {
  const s = await studentAccess(req.user, req.params.id, { write: true });
  const b = parse(z.object({ title: text(160).default("جلسة تدريب"), teacher_id: uuid.nullable().optional(), scheduled_at: z.string().datetime(), duration_minutes: z.number().int().min(15).max(240).default(45), meeting_url: z.string().trim().max(1200).default("") }), req.body);
  const ent = await pool.query("SELECT * FROM care_entitlements WHERE student_id=$1", [req.params.id]);
  if (!validPackage(ent.rows[0]) || !ent.rows[0].specialist_enabled) throw forbidden("باقة الأخصائي غير متاحة");
  const count = await pool.query("SELECT count(*)::int AS n FROM care_sessions WHERE student_id=$1 AND status IN ('scheduled','completed')", [req.params.id]);
  const total = ent.rows[0].session_credits_total || 0;
  if (count.rows[0].n >= total) throw forbidden("لا يوجد رصيد جلسات متاح للحجز");
  let teacherId = b.teacher_id || (s.permissions.assigned_teacher ? req.user.id : null) || s.teacher_id;
  if (teacherId) {
    const assigned = await pool.query("SELECT 1 FROM care_student_teachers WHERE student_id=$1 AND teacher_id=$2 AND workspace_id=$3 AND active", [req.params.id, teacherId, s.workspace_id]);
    if (!assigned.rows[0]) throw badRequest("المعلم غير مكلّف حالياً بهذا الطفل");
  }
  const created = await pool.query(`INSERT INTO care_sessions(student_id,teacher_id,title,scheduled_at,duration_minutes,meeting_url,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [req.params.id, teacherId, b.title, b.scheduled_at, b.duration_minutes, b.meeting_url, req.user.id]);
  await audit(pool, req.user, req.params.id, "session.scheduled", { session_id: created.rows[0].id });
  res.status(201).json(created.rows[0]);
}));

router.put("/sessions/:id", ah(async (req, res) => {
  const b = parse(z.object({ status: z.enum(["scheduled","completed","cancelled","no_show"]), notes: z.string().trim().max(4000).default(""), meeting_url: z.string().trim().max(1200).default("") }), req.body);
  const { rows } = await pool.query("SELECT * FROM care_sessions WHERE id=$1", [req.params.id]);
  if (!rows[0]) throw notFound("الجلسة");
  await studentAccess(req.user, rows[0].student_id, { write: true });
  await pool.query("UPDATE care_sessions SET status=$2,notes=$3,meeting_url=$4,completed_at=CASE WHEN $2='completed' THEN COALESCE(completed_at,now()) ELSE NULL END WHERE id=$1", [req.params.id, b.status, b.notes, b.meeting_url]);
  res.json({ success: true });
}));

router.post("/students/:id/messages", ah(async (req, res) => {
  const s = await studentAccess(req.user, req.params.id);
  const b = parse(z.object({ text: text(4000), audience: z.enum(["family","staff"]).default("family") }), req.body);
  const isStaff = !!(s.permissions.manage || s.permissions.write || s.permissions.assigned_teacher || s.permissions.admin);
  const audience = s.permissions.guardian && !isStaff ? "staff" : b.audience;
  if (!s.permissions.guardian && !s.permissions.manage && !s.permissions.write && !s.permissions.admin) throw forbidden("لا يمكنك إرسال رسالة لهذا الملف");
  const created = await pool.query("INSERT INTO care_messages(student_id,author_id,audience,text) VALUES($1,$2,$3,$4) RETURNING *", [req.params.id, req.user.id, audience, b.text]);
  res.status(201).json(created.rows[0]);
}));

router.delete("/students/:id/permanent", ah(async (req, res) => {
  const s = await studentAccess(req.user, req.params.id);
  if (!s.permissions.guardian && !s.permissions.admin) throw forbidden("الحذف النهائي لصاحب حساب الطفل أو إدارة المنصة فقط");
  if (s.status !== "archived") throw badRequest("أرشف الملف أولاً قبل الحذف النهائي");
  const b = parse(z.object({ confirmation: z.string() }), req.body);
  if (b.confirmation.trim() !== s.child_name.trim()) throw badRequest("اكتب اسم الطفل كما هو لتأكيد الحذف النهائي");
  await withTransaction(async (db) => {
    await db.query("DELETE FROM care_messages WHERE student_id=$1", [req.params.id]);
    await db.query("DELETE FROM care_sessions WHERE student_id=$1", [req.params.id]);
    await db.query("DELETE FROM care_milestones WHERE goal_id IN (SELECT g.id FROM care_goals g JOIN care_plans p ON p.id=g.plan_id WHERE p.student_id=$1)", [req.params.id]);
    await db.query("DELETE FROM care_goals WHERE plan_id IN (SELECT id FROM care_plans WHERE student_id=$1)", [req.params.id]);
    await db.query("DELETE FROM care_plans WHERE student_id=$1", [req.params.id]);
    await db.query("DELETE FROM care_reports WHERE student_id=$1", [req.params.id]);
    await db.query("DELETE FROM care_notes WHERE student_id=$1", [req.params.id]);
    await db.query("DELETE FROM care_student_teachers WHERE student_id=$1", [req.params.id]);
    await db.query("DELETE FROM care_entitlements WHERE student_id=$1", [req.params.id]);
    await db.query("DELETE FROM care_audit WHERE student_id=$1", [req.params.id]);
    await db.query("DELETE FROM care_students WHERE student_id=$1", [req.params.id]);
    await db.query("DELETE FROM student_profiles WHERE id=$1", [req.params.id]);
  });
  res.json({ success: true });
}));

export default router;
