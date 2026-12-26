import { withTransaction } from "../db.js";
import { learningAccess } from "./careAccess.js";
import { mergeFreeAnimalSpeech } from "./freeAnimalSpeechPolicy.js";
import { forbidden } from "../utils/AppError.js";

// Serialize with quiz and generic free-progress writes. No public client API
// can submit an evaluation or request this reward directly.
export async function saveFreeAnimalEvaluation(user, studentId, word, evaluation) {
  if (!mergeFreeAnimalSpeech({}, word, evaluation)) return null;
  return withTransaction(async db => {
    await db.query("SELECT id FROM student_profiles WHERE id=$1 FOR UPDATE", [studentId]);
    const access = await learningAccess(user, studentId, db);
    if (!access.enforced || !access.owner || access.access_mode !== "individual_free" ||
        !access.free_groups?.includes("level1.animals")) {
      throw forbidden("تغيرت صلاحية الباقة، حاول مرة أخرى");
    }
    await db.query("INSERT INTO progress (student_profile_id) VALUES ($1) ON CONFLICT DO NOTHING", [studentId]);
    const { rows } = await db.query("SELECT level1_progress FROM progress WHERE student_profile_id=$1 FOR UPDATE", [studentId]);
    const { level1_progress, awarded_points, matched } = mergeFreeAnimalSpeech(rows[0].level1_progress, word, evaluation);
    const updated = await db.query(
      "UPDATE progress SET level1_progress=$2::jsonb, total_score=COALESCE(total_score,0)+$3 WHERE student_profile_id=$1 RETURNING total_score",
      [studentId, JSON.stringify(level1_progress), awarded_points],
    );
    return { saved: true, awarded_points, matched, total_score: updated.rows[0].total_score };
  });
}
