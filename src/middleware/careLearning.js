import { pool } from "../db.js";
import { enforced, requireLearning, learningAccess } from "../services/careAccess.js";
import { forbidden, badRequest } from "../utils/AppError.js";
import { z } from "zod";
import { isFreeAiRouteAllowed } from "../services/freeAnimalPolicy.js";
export async function careAiGate(req, res, next) {
  try {
    if (!enforced() || req.user?.role === "admin") return next();
    let id = req.headers["x-student-profile-id"];
    const freeFeatureEnabled = process.env.CARE_FREE_ACCESS_ENABLED === "true";
    if (freeFeatureEnabled && !id) throw forbidden("اختر ملف الطفل أولاً");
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
    if (!freeFeatureEnabled) {
      await requireLearning(req.user, id, null, { ai: true });
      return next();
    }
    const access = await learningAccess(req.user, id);
    if (access.access_mode === "individual_free") {
      if (!isFreeAiRouteAllowed(req.method, req.path)) {
        throw forbidden("الذكاء الاصطناعي المجاني متاح لتدريبات الحيوانات فقط");
      }
      req.freeAnimalAccess = true;
      req.freeAnimalStudentId = id;
      return next();
    }
    await requireLearning(req.user, id, null, { ai: true });
    next();
  } catch (e) {
    next(e);
  }
}
