import { Router } from "express";
import { z } from "zod";
import { pool, withTransaction } from "../db.js";
import { requireAuth, requireAdmin } from "../middleware/auth.js";
import { asyncHandler as ah } from "../utils/asyncHandler.js";
import { badRequest, forbidden, notFound } from "../utils/AppError.js";
import {
  workspaceAccess,
  workspaceForUser,
  studentAccess,
  learningAccess,
  validPackage,
  enforced,
  audit,
} from "../services/careAccess.js";
import { careCatalog, goalEvidence } from "../services/careCatalog.js";
import {
  getAuthUserByEmail,
  createManagedAuthUser,
} from "../services/firebaseAdmin.js";
import { sendReportEmail } from "../services/email.service.js";
const router = Router();
router.use(requireAuth);
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
const uuid = z.string().uuid(),
  levels = z
    .array(z.number().int().min(0).max(10))
    .max(11)
    .transform((x) => [...new Set(x)]);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((x) => !isNaN(Date.parse(x)), "تاريخ غير صحيح");
const text = (max = 160) => z.string().trim().min(1).max(max);
const parse = (schema, body) => {
  const r = schema.safeParse(body);
  if (!r.success) throw badRequest("راجع البيانات المطلوبة", r.error.flatten());
  return r.data;
};
router.param("id", (req, res, next, id) => {
  if (!uuid.safeParse(id).success) return next(badRequest("معرّف غير صحيح"));
  next();
});
async function registeredUser(email, db = pool) {
  const { rows } = await db.query(
    "SELECT id FROM users WHERE lower(email)=$1",
    [email.toLowerCase().trim()],
  );
  if (!rows[0])
    throw badRequest(
      "يجب أن يسجل صاحب البريد الدخول إلى المنصة مرة واحدة أولاً",
    );
  return rows[0].id;
}
router.get(
  "/me",
  ah(async (req, res) => {
    const workspaces = await pool.query(
      `SELECT w.*,m.role AS member_role FROM care_workspaces w LEFT JOIN care_members m
 ON m.workspace_id=w.id AND m.user_id=$1 AND m.active WHERE ($2 OR m.user_id IS NOT NULL) ORDER BY w.created_at`,
      [req.user.id, req.user.role === "admin"],
    );
    const children = await pool.query(
      `SELECT s.id,s.child_name,c.status,c.workspace_id,w.name AS workspace_name FROM student_profiles s
 LEFT JOIN care_students c ON c.student_id=s.id LEFT JOIN care_workspaces w ON w.id=c.workspace_id WHERE s.user_id=$1 ORDER BY s.created_at`,
      [req.user.id],
    );
    const trainingChildren = await pool.query(
      `SELECT DISTINCT s.id,s.child_name,c.workspace_id,w.name AS workspace_name,c.status
       FROM care_students c
       JOIN student_profiles s ON s.id=c.student_id
       JOIN care_workspaces w ON w.id=c.workspace_id AND w.active
       JOIN care_members m ON m.workspace_id=c.workspace_id AND m.user_id=$1 AND m.active
       LEFT JOIN care_student_teachers st ON st.student_id=c.student_id AND st.workspace_id=c.workspace_id AND st.teacher_id=$1
       LEFT JOIN care_entitlements e ON e.student_id=c.student_id
       WHERE c.status='active' AND e.specialist_enabled
         AND (e.expires_at IS NULL OR e.expires_at>now())
         AND (m.role='manager' OR (m.role='teacher' AND st.active))
       ORDER BY s.child_name`,
      [req.user.id],
    );
    res.json({
      workspaces: workspaces.rows.map(w => workspaceForUser(req.user, w)),
      children: children.rows,
      training_children: trainingChildren.rows,
      admin: req.user.role === "admin",
      enforced: enforced(),
      catalog: careCatalog,
    });
  }),
);
router.get(
  "/admin/students",
  requireAdmin,
  ah(async (req, res) => {
    const q = String(req.query.q || "").slice(0, 100);
    const { rows } = await pool.query(
      `SELECT s.id,s.child_name,u.email FROM student_profiles s JOIN users u ON u.id=s.user_id
 WHERE s.child_name ILIKE $1 OR u.email ILIKE $1 ORDER BY s.created_at DESC LIMIT 100`,
      [`%${q}%`],
    );
    res.json(rows);
  }),
);
router.post(
  "/workspaces",
  requireAdmin,
  ah(async (req, res) => {
    const b = parse(
      z.object({
        name: text(),
        kind: z.enum(["center", "school", "nursery", "specialist"]),
        manager_email: z.string().email(),
      }),
      req.body,
    );
    const result = await withTransaction(async (db) => {
      const manager = await registeredUser(b.manager_email, db);
      const { rows } = await db.query(
        "INSERT INTO care_workspaces(name,kind) VALUES($1,$2) RETURNING *",
        [b.name, b.kind],
      );
      await db.query(
        "INSERT INTO care_members(workspace_id,user_id,role) VALUES($1,$2,'manager')",
        [rows[0].id, manager],
      );
      await audit(db, req.user, null, "workspace.created", {
        workspace_id: rows[0].id,
      });
      return rows[0];
    });
    res.status(201).json(result);
  }),
);
router.get(
  "/workspaces/:id",
  ah(async (req, res) => {
    const w = await workspaceAccess(req.user, req.params.id);
    const manager = w.member_role === "manager" || req.user.role === "admin";
    const members = await pool.query(
      `SELECT m.user_id,m.role,m.active,u.email FROM care_members m JOIN users u ON u.id=m.user_id
 WHERE m.workspace_id=$1 AND ($2 OR m.user_id=$3) ORDER BY m.role,u.email`,
      [w.id, manager, req.user.id],
    );
    const students = await pool.query(
      `SELECT s.id,s.child_name,s.child_age,c.status,c.teacher_id,c.education,
 e.allowed_levels,e.ai_enabled,e.specialist_enabled,e.expires_at,
 (SELECT count(*)::int FROM care_goals g JOIN care_plans p ON p.id=g.plan_id WHERE p.student_id=s.id AND p.status='active') AS goal_count,
 (SELECT count(*)::int FROM care_goals g JOIN care_plans p ON p.id=g.plan_id WHERE p.student_id=s.id AND p.status='active' AND g.status='mastered') AS mastered_count
 FROM care_students c JOIN student_profiles s ON s.id=c.student_id LEFT JOIN care_entitlements e ON e.student_id=s.id
 WHERE c.workspace_id=$1 AND ($2 OR (
   c.status='active' AND e.specialist_enabled AND (e.expires_at IS NULL OR e.expires_at>now())
   AND EXISTS(SELECT 1 FROM care_student_teachers st WHERE st.student_id=c.student_id AND st.workspace_id=c.workspace_id AND st.teacher_id=$3 AND st.active)
 ))
 ORDER BY s.child_name`,
      [w.id, manager, req.user.id],
    );
    res.json({
      workspace: w,
      manage: manager,
      members: members.rows,
      students: students.rows,
    });
  }),
);
router.post(
  "/workspaces/:id/members",
  ah(async (req, res) => {
    await workspaceAccess(req.user, req.params.id, true);

    const b = parse(
      z.object({
        email: z.string().email(),
        password: z.string().min(8).max(128).optional(),
        active: z.boolean().default(true),
      }),
      req.body,
    );

    const email = b.email.trim().toLowerCase();

    const existingDbUser = await pool.query(
      "SELECT id,email,auth_provider_id FROM users WHERE lower(email)=lower($1)",
      [email],
    );

    if (existingDbUser.rows.length > 1) {
      throw badRequest("تعذر تأكيد هوية حساب المعلم. تواصل مع الإدارة.");
    }
    let userId = existingDbUser.rows[0]?.id || null;
    let firebaseUid = existingDbUser.rows[0]?.auth_provider_id || null;

    if (!userId) {
      let authUser = await getAuthUserByEmail(email);

      if (!authUser) {
        if (!b.password) {
          throw badRequest("اكتب كلمة مرور مؤقتة للمعلم الجديد");
        }

        authUser = await createManagedAuthUser({
          email,
          password: b.password,
        });

      }

      firebaseUid = authUser.uid;

      // New managed accounts also need email verification. Do not delete a
      // Firebase identity on a SQL error: a concurrent request may own it.
      const created = await pool.query(
        `INSERT INTO users(email,auth_provider_id,role,email_verification_required)
         VALUES($1,$2,'user',true)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [email, firebaseUid],
      );
      userId = created.rows[0]?.id;
      if (!userId) {
        const concurrent = await pool.query(
          "SELECT id FROM users WHERE lower(email)=$1 AND auth_provider_id=$2",
          [email, firebaseUid],
        );
        userId = concurrent.rows[0]?.id;
        if (!userId || concurrent.rows.length !== 1) {
          throw badRequest("تعذر تأكيد هوية حساب المعلم. تواصل مع الإدارة.");
        }
      }
    }

    const old = await pool.query(
      "SELECT role FROM care_members WHERE workspace_id=$1 AND user_id=$2",
      [req.params.id, userId],
    );

    if (old.rows[0]?.role === "manager") {
      throw badRequest("لا يمكن تعديل مدير الجهة من قائمة المعلمين");
    }

    await withTransaction(async (db) => {
      await db.query(
        `INSERT INTO care_members(workspace_id,user_id,role,active)
         VALUES($1,$2,'teacher',$3)
         ON CONFLICT(workspace_id,user_id)
         DO UPDATE SET role='teacher',active=$3`,
        [req.params.id, userId, b.active],
      );

      await audit(db, req.user, null, "teacher.membership_updated", {
        workspace_id: req.params.id,
        teacher_id: userId,
        email,
        active: b.active,
      });
    });

    res.status(existingDbUser.rows[0] ? 200 : 201).json({
      success: true,
      teacher: {
        user_id: userId,
        email,
        active: b.active,
        account_created: !existingDbUser.rows[0],
      },
    });
  }),
);
router.post(
  "/workspaces/:id/students",
  ah(async (req, res) => {
    await workspaceAccess(req.user, req.params.id, true);
    const b = parse(
      z.object({
        child_name: text(),
        child_age: z.enum(["0-1", "2", "3", "4", "5", "6", "6+"]).optional(),
      }),
      req.body,
    );
    const result = await withTransaction(async (db) => {
      const { rows } = await db.query(
        "INSERT INTO student_profiles(user_id,child_name,child_age) VALUES($1,$2,$3) RETURNING *",
        [req.user.id, b.child_name, b.child_age || null],
      );
      const id = rows[0].id;
      await db.query("INSERT INTO progress(student_profile_id) VALUES($1)", [
        id,
      ]);
      await db.query(
        "INSERT INTO care_students(student_id,workspace_id,status,consent_at) VALUES($1,$2,'active',now())",
        [id, req.params.id],
      );
      await audit(db, req.user, id, "student.created");
      return rows[0];
    });
    res.status(201).json(result);
  }),
);
// Guardian starts a link by providing an exact workspace ID. No child search is exposed to teachers.
// Guardian starts a link using the workspace join code.
// workspace_id remains temporarily supported for backward compatibility.
router.post(
  "/students/:id/link",
  ah(async (req, res) => {
    const b = parse(
      z
        .object({
          join_code: z
            .string()
            .trim()
            .toUpperCase()
            .regex(/^PE-[0-9A-F]{10}$/, "رمز جهة التدريب غير صحيح")
            .optional(),

          workspace_id: uuid.optional(),
        })
        .refine((data) => data.join_code || data.workspace_id, {
          message: "رمز جهة التدريب مطلوب",
        }),
      req.body,
    );

    const own = await pool.query(
      "SELECT user_id FROM student_profiles WHERE id=$1",
      [req.params.id],
    );

    if (!own.rows[0] || own.rows[0].user_id !== req.user.id)
      throw forbidden("الربط يطلبه صاحب حساب الطفل");

    const w = b.join_code
      ? await pool.query(
        "SELECT id FROM care_workspaces WHERE join_code=$1 AND active",
        [b.join_code],
      )
      : await pool.query(
        "SELECT id FROM care_workspaces WHERE id=$1 AND active",
        [b.workspace_id],
      );

    if (!w.rows[0]) throw badRequest("رمز جهة التدريب غير صحيح أو الجهة غير متاحة");

    const inserted = await pool.query(
      `INSERT INTO care_students(
        student_id,
        workspace_id,
        status,
        consent_at
      )
      VALUES($1,$2,'pending',now())
      ON CONFLICT(student_id) DO NOTHING
      RETURNING student_id`,
      [req.params.id, w.rows[0].id],
    );

    if (!inserted.rows.length)
      throw badRequest("الطفل مرتبط بالفعل بجهة تدريب؛ راجع الإدارة للنقل");

    res.status(201).json({ success: true });
  }),
);
router.put(
  "/students/:id/manage",
  ah(async (req, res) => {
    const b = parse(
      z.object({
        teacher_id: uuid.nullable(),
        status: z.enum(["active", "archived"]),
        birth_date: date.nullable(),
        diagnosis: z.string().max(2000),
        iq_note: z.string().max(160),
        education: z.string().max(160),
      }),
      req.body,
    );
    // Managers may accept pending links, without reading their private history first.
    const link = await pool.query(
      "SELECT workspace_id FROM care_students WHERE student_id=$1",
      [req.params.id],
    );
    if (!link.rows[0]) throw notFound("الطفل");
    await workspaceAccess(req.user, link.rows[0].workspace_id, true);
    await withTransaction(async (db) => {
      await db.query("SELECT id FROM student_profiles WHERE id=$1 FOR UPDATE", [req.params.id]);

      const oldTeacher = await db.query("SELECT teacher_id FROM care_students WHERE student_id=$1", [req.params.id]);
      const previousTeacher = oldTeacher.rows[0]?.teacher_id || null;
      const effectiveTeacherId = b.status === "archived" ? null : b.teacher_id;

      if (effectiveTeacherId) {
        const m = await db.query(
          "SELECT user_id FROM care_members WHERE workspace_id=$1 AND user_id=$2 AND role='teacher' AND active",
          [link.rows[0].workspace_id, effectiveTeacherId],
        );

        if (!m.rows[0]) throw badRequest("اختر معلماً نشطاً من نفس الجهة");
      }

      await db.query(
        "UPDATE care_students SET teacher_id=$2,status=$3,birth_date=$4,diagnosis=$5,iq_note=$6,education=$7 WHERE student_id=$1",
        [
          req.params.id,
          effectiveTeacherId,
          b.status,
          b.birth_date,
          b.diagnosis,
          b.iq_note,
          b.education,
        ],
      );

      if (b.status === "archived") {
        await db.query(
          "UPDATE care_student_teachers SET active=false,unassigned_at=COALESCE(unassigned_at,now()),can_view_history=false WHERE student_id=$1 AND active=true",
          [req.params.id],
        );
      } else {
        if (previousTeacher && previousTeacher !== effectiveTeacherId) {
          await db.query(
            "UPDATE care_student_teachers SET active=false,unassigned_at=now(),can_view_history=false WHERE student_id=$1 AND teacher_id=$2",
            [req.params.id, previousTeacher],
          );
        }

        if (effectiveTeacherId) {
          await db.query(
            `INSERT INTO care_student_teachers(student_id,workspace_id,teacher_id,active,can_view_history,assigned_by,assigned_at,unassigned_at)
         VALUES($1,$2,$3,true,true,$4,now(),NULL)
         ON CONFLICT(student_id,teacher_id) DO UPDATE SET workspace_id=EXCLUDED.workspace_id,active=true,can_view_history=true,assigned_by=$4,assigned_at=now(),unassigned_at=NULL`,
            [req.params.id, link.rows[0].workspace_id, effectiveTeacherId, req.user.id],
          );
        }
      }

      await audit(db, req.user, req.params.id, "student.managed", {
        status: b.status,
        teacher_id: effectiveTeacherId,
      });
    });
    res.json({ success: true });
  }),
);

router.put(
  "/students/:id/guardian-status",
  ah(async (req, res) => {
    const b = parse(
      z.object({
        status: z.enum(["active", "archived"]),
      }),
      req.body,
    );

    const current = await studentAccess(req.user, req.params.id);

    if (!current.permissions.guardian && !current.permissions.admin) {
      throw forbidden("تغيير حالة الملف متاح لولي الأمر أو إدارة المنصة فقط");
    }

    if (current.status === "pending") {
      throw badRequest("لا يمكن تغيير حالة ملف ما زال في انتظار التفعيل");
    }

    await withTransaction(async (db) => {
      await db.query("SELECT id FROM student_profiles WHERE id=$1 FOR UPDATE", [req.params.id]);
      const { rows } = await db.query(
        "SELECT status FROM care_students WHERE student_id=$1 FOR UPDATE",
        [req.params.id],
      );

      if (!rows[0]) throw notFound("الطفل");

      if (b.status === "archived") {
        await db.query(
          "UPDATE care_students SET status='archived',teacher_id=NULL WHERE student_id=$1",
          [req.params.id],
        );

        await db.query(
          "UPDATE care_student_teachers SET active=false,unassigned_at=COALESCE(unassigned_at,now()),can_view_history=false WHERE student_id=$1 AND active=true",
          [req.params.id],
        );
      } else {
        await db.query(
          "UPDATE care_students SET status='active' WHERE student_id=$1",
          [req.params.id],
        );
      }

      await audit(
        db,
        req.user,
        req.params.id,
        "student.guardian_status_updated",
        { status: b.status },
      );
    });

    res.json({ success: true });
  }),
);
router.get(
  "/students/:id/access",
  ah(async (req, res) =>
    res.json(await learningAccess(req.user, req.params.id)),
  ),
);
router.get(
  "/students/:id/package",
  requireAdmin,
  ah(async (req, res) => {
    const { rows } = await pool.query(
      "SELECT * FROM care_entitlements WHERE student_id=$1",
      [req.params.id],
    );
    res.json(rows[0] || null);
  }),
);
router.put(
  "/students/:id/package",
  requireAdmin,
  ah(async (req, res) => {
    const b = parse(
      z.object({
        package_type: z.enum(["ai", "specialist", "combined", "custom"]),
        session_credits_total: z.number().int().min(0).max(500),
        allowed_levels: levels,
        ai_enabled: z.boolean(),
        specialist_enabled: z.boolean(),
        expires_at: z.string().datetime().nullable(),
        reference: text(200),
      }),
      req.body,
    );

    await withTransaction(async (db) => {
      const s = await db.query(
        "SELECT id FROM student_profiles WHERE id=$1 FOR UPDATE",
        [req.params.id],
      );

      if (!s.rows.length) throw notFound("الطفل");

      const normalizedLevels = [...new Set(b.allowed_levels)].sort((a, b) => a - b);

      await db.query(
        `INSERT INTO care_entitlements(
          student_id,
          package_type,
          session_credits_total,
          allowed_levels,
          ai_enabled,
          specialist_enabled,
          expires_at,
          reference,
          updated_by
        )
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT(student_id) DO UPDATE SET
          package_type=$2,
          session_credits_total=$3,
          allowed_levels=$4,
          ai_enabled=$5,
          specialist_enabled=$6,
          expires_at=$7,
          reference=$8,
          updated_by=$9,
          updated_at=now()`,
        [
          req.params.id,
          b.package_type,
          b.session_credits_total,
          normalizedLevels,
          b.ai_enabled,
          b.specialist_enabled,
          b.expires_at,
          b.reference,
          req.user.id,
        ],
      );

      await db.query(
        "UPDATE care_students SET enabled_levels=ARRAY(SELECT unnest(enabled_levels) INTERSECT SELECT unnest($2::integer[])) WHERE student_id=$1",
        [req.params.id, normalizedLevels],
      );

      await audit(db, req.user, req.params.id, "package.updated", {
        ...b,
        allowed_levels: normalizedLevels,
      });
    });

    res.json({ success: true });
  }),
);
router.put(
  "/students/:id/levels",
  ah(async (req, res) => {
    const b = parse(z.object({ enabled_levels: levels }), req.body);

    await withTransaction(async (db) => {
      await db.query("SELECT id FROM student_profiles WHERE id=$1 FOR UPDATE", [
        req.params.id,
      ]);

      await studentAccess(req.user, req.params.id, { write: true, db });

      const { rows } = await db.query(
        "SELECT * FROM care_entitlements WHERE student_id=$1",
        [req.params.id],
      );

      const entitlement = rows[0];

      if (
        !validPackage(entitlement) ||
        b.enabled_levels.some((x) => !entitlement.allowed_levels.includes(x))
      ) {
        throw forbidden("لا يمكن فتح مستوى خارج الباقة");
      }

      const paidLevels = [...new Set(entitlement.allowed_levels || [])].sort(
        (a, b) => a - b,
      );

      const requestedLevels = [...new Set(b.enabled_levels)].sort(
        (a, b) => a - b,
      );

      if (requestedLevels.length !== b.enabled_levels.length) {
        throw badRequest("قائمة المستويات تحتوي على قيم مكررة");
      }

      const expectedPrefix = paidLevels.slice(0, requestedLevels.length);

      const sequential =
        requestedLevels.length === expectedPrefix.length &&
        requestedLevels.every(
          (level, index) => level === expectedPrefix[index],
        );

      if (!sequential) {
        throw badRequest(
          "يجب فتح المستويات بالترتيب، ولا يمكن تخطي مستوى مدفوع سابق",
        );
      }

      await db.query(
        "UPDATE care_students SET enabled_levels=$2 WHERE student_id=$1",
        [req.params.id, requestedLevels],
      );

      await audit(db, req.user, req.params.id, "levels.updated", {
        enabled_levels: requestedLevels,
      });
    });

    res.json({ success: true });
  }),
);
async function detail(user, id, { report = false } = {}) {
  const student = await studentAccess(user, id);
  const staff = student.permissions.manage || student.permissions.write;
  const [progress, recordings, plans, goals, notes, entitlement, reports] =
    await Promise.all([
      pool.query("SELECT * FROM progress WHERE student_profile_id=$1", [id]),
      pool.query(
        "SELECT * FROM recordings WHERE student_profile_id=$1 ORDER BY created_at DESC LIMIT 200",
        [id],
      ),
      pool.query(
        "SELECT * FROM care_plans WHERE student_id=$1 ORDER BY created_at DESC",
        [id],
      ),
      pool.query(
        "SELECT g.* FROM care_goals g JOIN care_plans p ON p.id=g.plan_id WHERE p.student_id=$1 ORDER BY g.updated_at DESC",
        [id],
      ),
      pool.query(
        "SELECT n.* FROM care_notes n WHERE student_id=$1 AND ($2 OR visibility='family') ORDER BY session_date DESC,created_at DESC LIMIT 200",
        [id, staff && !report],
      ),

      pool.query(
        "SELECT package_type,session_credits_total,allowed_levels,ai_enabled,specialist_enabled,expires_at,reference FROM care_entitlements WHERE student_id=$1",
        [id],
      ),

      pool.query(
        "SELECT id,created_at FROM care_reports WHERE student_id=$1 ORDER BY created_at DESC LIMIT 100",
        [id],
      ),
    ]);
  return {
    student,
    progress: progress.rows[0] || null,
    recordings: recordings.rows,
    recordings_limit: 200,
    plans: plans.rows,
    goals: goals.rows.map((g) => ({
      ...g,
      activity_evidence: goalEvidence(g, progress.rows[0]),
    })),
    notes: notes.rows,
    package: entitlement.rows[0] || null,
    reports: reports.rows,
  };
}
router.get(
  "/students/:id",
  ah(async (req, res) => res.json(await detail(req.user, req.params.id))),
);
router.post(
  "/students/:id/plans",
  ah(async (req, res) => {
    await studentAccess(req.user, req.params.id, { write: true });

    const b = parse(
      z.object({
        title: text(),
        starts_on: date,
        ends_on: date.nullable(),
      }),
      req.body,
    );

    if (b.ends_on && b.ends_on < b.starts_on) {
      throw badRequest("نهاية الخطة قبل بدايتها");
    }

    const created = await withTransaction(async (db) => {
      await db.query("SELECT id FROM student_profiles WHERE id=$1 FOR UPDATE", [req.params.id]);

      await db.query(
        "UPDATE care_plans SET status='archived' WHERE student_id=$1 AND status='active'",
        [req.params.id],
      );

      const { rows } = await db.query(
        "INSERT INTO care_plans(student_id,title,starts_on,ends_on,created_by,status) VALUES($1,$2,$3,$4,$5,'active') RETURNING *",
        [req.params.id, b.title, b.starts_on, b.ends_on, req.user.id],
      );

      await audit(db, req.user, req.params.id, "plan.created", {
        plan_id: rows[0].id,
      });

      return rows[0];
    });

    res.status(201).json(created);
  }),
);
router.put(
  "/plans/:id",
  ah(async (req, res) => {
    const b = parse(
      z.object({ status: z.enum(["active", "archived"]) }),
      req.body,
    );
    const { rows } = await pool.query(
      "SELECT student_id FROM care_plans WHERE id=$1",
      [req.params.id],
    );
    if (!rows[0]) throw notFound("الخطة");
    await studentAccess(req.user, rows[0].student_id, { write: true });
    await pool.query("UPDATE care_plans SET status=$2 WHERE id=$1", [
      req.params.id,
      b.status,
    ]);
    res.json({ success: true });
  }),
);
router.post(
  "/plans/:id/goals",
  ah(async (req, res) => {
    const b = parse(
      z.object({
        catalog_id: text(100),
        target_text: z.string().trim().max(300).default(""),
        criteria: text(1000),
      }),
      req.body,
    );
    const item = careCatalog.find((x) => x.id === b.catalog_id);
    if (!item) throw badRequest("اختر هدفاً من القائمة");
    const { rows } = await pool.query("SELECT * FROM care_plans WHERE id=$1", [
      req.params.id,
    ]);
    const p = rows[0];
    if (!p) throw notFound("الخطة");
    await withTransaction(async (db) => {
      await db.query("SELECT id FROM student_profiles WHERE id=$1 FOR UPDATE", [
        p.student_id,
      ]);
      const c = await studentAccess(req.user, p.student_id, {
        write: true,
        db,
      });
      if (p.status !== "active") throw badRequest("الخطة مؤرشفة");
      const e = await db.query(
        "SELECT * FROM care_entitlements WHERE student_id=$1",
        [p.student_id],
      );
      if (
        !validPackage(e.rows[0]) ||
        !e.rows[0].allowed_levels.includes(item.level)
      )
        throw forbidden("الهدف خارج باقة الطفل");
      await db.query(
        "INSERT INTO care_goals(plan_id,catalog_id,title,level,target_text,criteria,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          p.id,
          item.id,
          item.title,
          item.level,
          b.target_text,
          b.criteria,
          req.user.id,
        ],
      );
      await audit(db, req.user, c.student_id, "goal.created", {
        catalog_id: item.id,
      });
    });
    res.status(201).json({ success: true });
  }),
);
router.put(
  "/goals/:id",
  ah(async (req, res) => {
    const b = parse(
      z.object({
        status: z.enum(["planned", "in_progress", "completed", "mastered"]),
        evidence: z.string().trim().max(4000),
      }),
      req.body,
    );
    if (["completed", "mastered"].includes(b.status) && !b.evidence)
      throw badRequest("اكتب الدليل أو الملاحظة قبل اعتماد الإنجاز");
    const { rows } = await pool.query(
      "SELECT p.student_id,p.status FROM care_goals g JOIN care_plans p ON p.id=g.plan_id WHERE g.id=$1",
      [req.params.id],
    );
    if (!rows[0]) throw notFound("الهدف");
    await studentAccess(req.user, rows[0].student_id, { write: true });
    if (rows[0].status !== "active") throw badRequest("الخطة مؤرشفة");
    await withTransaction(async (db) => {
      await db.query(
        "UPDATE care_goals SET status=$2,evidence=$3,updated_by=$4,updated_at=now() WHERE id=$1",
        [req.params.id, b.status, b.evidence, req.user.id],
      );
      await audit(db, req.user, rows[0].student_id, "goal.assessed", {
        goal_id: req.params.id,
        status: b.status,
        evidence: b.evidence,
      });
    });
    res.json({ success: true });
  }),
);
router.delete(
  "/goals/:id",
  ah(async (req, res) => {
    await withTransaction(async (db) => {
      const { rows } = await db.query(
        `SELECT g.id,g.title,p.student_id,p.status AS plan_status
         FROM care_goals g
         JOIN care_plans p ON p.id=g.plan_id
         WHERE g.id=$1
         FOR UPDATE`,
        [req.params.id],
      );

      if (!rows[0]) throw notFound("الهدف");

      await studentAccess(req.user, rows[0].student_id, { write: true, db });

      if (rows[0].plan_status !== "active") {
        throw badRequest("لا يمكن حذف هدف من خطة مؤرشفة");
      }

      await db.query("DELETE FROM care_milestones WHERE goal_id=$1", [req.params.id]);
      await db.query("DELETE FROM care_goals WHERE id=$1", [req.params.id]);

      await audit(db, req.user, rows[0].student_id, "goal.deleted", {
        goal_id: req.params.id,
        title: rows[0].title,
      });
    });

    res.json({ success: true });
  }),
);
router.post(
  "/students/:id/notes",
  ah(async (req, res) => {
    await studentAccess(req.user, req.params.id, { write: true });
    const b = parse(
      z.object({
        text: text(6000),
        visibility: z.enum(["family", "staff"]),
        session_date: date,
      }),
      req.body,
    );
    await pool.query(
      "INSERT INTO care_notes(student_id,author_id,text,visibility,session_date) VALUES($1,$2,$3,$4,$5)",
      [req.params.id, req.user.id, b.text, b.visibility, b.session_date],
    );
    res.status(201).json({ success: true });
  }),
);
router.post(
  "/students/:id/reports",
  ah(async (req, res) => {
    await studentAccess(req.user, req.params.id, { write: true });

    const d = await detail(req.user, req.params.id, { report: true });

    const [sessionsResult, teachersResult, milestonesResult] = await Promise.all([
      pool.query(
        `SELECT cs.id,cs.title,cs.scheduled_at,cs.duration_minutes,cs.status,cs.notes,cs.completed_at,u.email AS teacher_email
         FROM care_sessions cs
         LEFT JOIN users u ON u.id=cs.teacher_id
         WHERE cs.student_id=$1
         ORDER BY cs.scheduled_at DESC
         LIMIT 100`,
        [req.params.id],
      ),

      pool.query(
        `SELECT st.teacher_id,st.active,st.assigned_at,st.unassigned_at,u.email AS teacher_email
         FROM care_student_teachers st
         JOIN users u ON u.id=st.teacher_id
         WHERE st.student_id=$1
         ORDER BY st.active DESC,st.assigned_at DESC`,
        [req.params.id],
      ),

      pool.query(
        `SELECT m.id,m.goal_id,m.label,m.status,m.evidence,m.updated_at,g.title AS goal_title
 FROM care_milestones m
 JOIN care_goals g ON g.id=m.goal_id
 JOIN care_plans p ON p.id=g.plan_id
 WHERE p.student_id=$1 AND p.status='active'
 ORDER BY m.updated_at DESC`,
        [req.params.id],
      ),
    ]);

    const activePlans = d.plans.filter((p) => p.status === "active");
    const activePlanIds = new Set(activePlans.map((p) => p.id));
    const activeGoals = d.goals.filter((g) => activePlanIds.has(g.plan_id));

    const sessions = sessionsResult.rows;
    const completedSessions = sessions.filter((x) => x.status === "completed");
    const scheduledSessions = sessions.filter((x) => x.status === "scheduled");
    const sessionTotal = Number(d.package?.session_credits_total || 0);

    const safeRecordings = d.recordings.slice(0, 20).map((r) => ({
      id: r.id,
      level: r.level,
      exercise_type: r.exercise_type,
      target_text: r.target_text,
      attempts: r.attempts,
      success: r.success,
      ai_feedback: r.ai_feedback,
      created_at: r.created_at,
    }));

    const snapshot = {
      child_name: d.student.child_name,
      child_age: d.student.child_age,
      education: d.student.education,
      issuer: d.student.workspace_name,
      created_at: new Date().toISOString(),

      plans: activePlans,
      goals: activeGoals,

      teachers: teachersResult.rows,
      milestones: milestonesResult.rows,

      sessions: sessions.map((s) => ({
        id: s.id,
        title: s.title,
        scheduled_at: s.scheduled_at,
        duration_minutes: s.duration_minutes,
        status: s.status,
        notes: s.notes,
        completed_at: s.completed_at,
        teacher_email: s.teacher_email,
      })),

      session_summary: {
        total: sessionTotal,
        completed: completedSessions.length,
        scheduled: scheduledSessions.length,
        remaining: Math.max(0, sessionTotal - completedSessions.length - scheduledSessions.length),
      },

      notes: d.notes.map((n) => ({
        text: n.text,
        session_date: n.session_date,
      })),

      recordings: safeRecordings,

      recordings_summary: {
        sample_count: d.recordings.length,
        limit: 200,
        successful: d.recordings.filter((r) => r.success).length,
        unsuccessful: d.recordings.filter((r) => !r.success).length,
      },

      total_score: d.progress?.total_score || 0,

      training_indicator: (() => {
        if (!activeGoals.length) {
          return {
            label: "لم يُحدد بعد",
            percent: 0,
            note: "مؤشر تدريبي آلي غير تشخيصي.",
          };
        }

        const points = activeGoals.reduce(
          (sum, g) =>
            sum +
            (g.status === "mastered"
              ? 1
              : g.status === "completed"
                ? 0.75
                : g.status === "in_progress"
                  ? 0.35
                  : 0),
          0,
        );

        const percent = Math.round((points / activeGoals.length) * 100);

        const label =
          percent < 25
            ? "يحتاج دعماً مكثفاً"
            : percent < 50
              ? "يحتاج دعماً"
              : percent < 75
                ? "يتقدم"
                : "تقدم قوي";

        return {
          label,
          percent,
          note: "مؤشر تدريبي آلي غير تشخيصي.",
        };
      })(),
    };

    const { rows } = await pool.query(
      "INSERT INTO care_reports(student_id,author_id,snapshot) VALUES($1,$2,$3) RETURNING id",
      [req.params.id, req.user.id, JSON.stringify(snapshot)],
    );

    const reportId = rows[0].id;

    const guardianResult = await pool.query(
      `SELECT u.email
   FROM student_profiles s
   JOIN users u ON u.id=s.user_id
   WHERE s.id=$1`,
      [req.params.id],
    );

    const guardianEmail = guardianResult.rows[0]?.email || null;

    let emailStatus = "no_recipient";
    let emailError = null;
    let emailSentAt = null;

    if (guardianEmail) {
      const delivery = await sendReportEmail({
        to: guardianEmail,
        reportId,
        snapshot,
      });

      emailStatus = delivery.status;
      emailError = delivery.error || null;

      if (delivery.sent) {
        emailSentAt = new Date();
      }
    }

    await pool.query(
      `UPDATE care_reports
   SET email_status=$2,
       email_sent_at=$3,
       email_error=$4
   WHERE id=$1`,
      [reportId, emailStatus, emailSentAt, emailError],
    );

    res.status(201).json({
      id: reportId,
      email_status: emailStatus,
    });
  }),

);
router.post(
  "/reports/:id/send-email",
  ah(async (req, res) => {
    const reportResult = await pool.query(
      "SELECT id,student_id,snapshot FROM care_reports WHERE id=$1",
      [req.params.id],
    );

    const report = reportResult.rows[0];
    if (!report) throw notFound("التقرير");

    await studentAccess(req.user, report.student_id, { write: true });

    const guardianResult = await pool.query(
      `SELECT u.email
       FROM student_profiles s
       JOIN users u ON u.id=s.user_id
       WHERE s.id=$1`,
      [report.student_id],
    );

    const guardianEmail = guardianResult.rows[0]?.email || null;

    if (!guardianEmail) {
      await pool.query(
        `UPDATE care_reports
         SET email_status='no_recipient',
             email_sent_at=NULL,
             email_error='Guardian email not found'
         WHERE id=$1`,
        [report.id],
      );

      return res.json({
        success: false,
        email_status: "no_recipient",
      });
    }

    const delivery = await sendReportEmail({
      to: guardianEmail,
      reportId: report.id,
      snapshot: report.snapshot,
    });

    await pool.query(
      `UPDATE care_reports
       SET email_status=$2,
           email_sent_at=$3,
           email_error=$4
       WHERE id=$1`,
      [
        report.id,
        delivery.status,
        delivery.sent ? new Date() : null,
        delivery.error || null,
      ],
    );

    res.json({
      success: delivery.sent,
      email_status: delivery.status,
    });
  }),
);
router.get(
  "/reports/:id",
  ah(async (req, res) => {
    const { rows } = await pool.query(
      "SELECT * FROM care_reports WHERE id=$1",
      [req.params.id],
    );
    if (!rows[0]) throw notFound("التقرير");
    await studentAccess(req.user, rows[0].student_id);
    res.json(rows[0]);
  }),
);
export default router;
