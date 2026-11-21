import { pool } from "../db.js";
import { enforced, requireLearning } from "../services/careAccess.js";
import { forbidden, badRequest } from "../utils/AppError.js";
import { z } from "zod";
export async function careAiGate(req, res, next) {
  try {
    if (!enforced() || req.user?.role === "admin") return next();
    let id = req.headers["x-student-profile-id"];
    if (id && !z.string().uuid().safeParse(id).success)
      throw badRequest("معرّف الطفل غير صحيح");
    if (!id) {
      const { rows } = await pool.query(
        "SELECT id FROM student_profiles WHERE user_id=$1 ORDER BY created_at ASC LIMIT 1",
        [req.user.id],
      );
      id = rows[0]?.id;
    }
    if (!id) throw forbidden("اختر ملف طفل بباقة ذكاء اصطناعي مفعلة");
    await requireLearning(req.user, id, null, { ai: true });
    next();
  } catch (e) {
    next(e);
  }
}
