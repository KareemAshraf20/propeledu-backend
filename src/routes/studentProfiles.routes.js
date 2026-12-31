import { Router } from 'express';
import { z } from 'zod';
import { pool, withTransaction } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { loadOwnedStudentProfile } from '../utils/ownership.js';
import { badRequest } from '../utils/AppError.js';

import { requireLearning, learningAccess, enforced } from '../services/careAccess.js';
import { isDeepStrictEqual } from 'node:util';
import { freeRecordingAllowed, isFreeAnimalWord, mergeFreeProgress, isFreeRecordingUrl } from '../services/freeAnimalPolicy.js';
import { mergeFreeAnimalQuiz, scoreFreeAnimalQuiz } from '../services/freeAnimalQuizPolicy.js';
import { config } from '../config.js';
import { consumeFreeQuota } from '../services/freeAnimalQuota.js';
import { resolveChildRecordingObjectName } from '../services/recordingStoragePolicy.js';
import { forbidden } from '../utils/AppError.js';
import multer from 'multer';
import {
  uploadBuffer,
  getSignedReadUrl,
  downloadRecordingAudio
} from '../services/storage.service.js';

const recordingUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024 // 10 MB
  }
});

const router = Router();
router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });

const studentProfileSchema = z.object({
  child_name: z.string().min(1),
  child_age: z.enum(['0-1', '2', '3', '4', '5', '6+']).optional(),
  parent_relation: z.enum(['ولي الأمر', 'جد/جدة', 'قريب', 'متخصص', 'آخر']).optional(),
  goals: z.array(z.string()).optional(),
  study_plan: z.record(z.any()).optional(),
  onboarding_completed: z.boolean().optional(),
});

// ---------------------------------------------------------------------
// StudentProfile CRUD (mirrors base44.entities.StudentProfile.*)
// ---------------------------------------------------------------------

router.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query(
      'SELECT * FROM student_profiles WHERE user_id = $1 ORDER BY created_at ASC',
      [req.user.id]
    );
    res.json(rows);
  })
);

router.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const parsed = studentProfileSchema.safeParse(req.body);
    if (!parsed.success) throw badRequest('Invalid student profile payload', parsed.error.flatten());
    const b = parsed.data;

    const { rows } = await pool.query(
      `INSERT INTO student_profiles
         (user_id, child_name, child_age, parent_relation, goals, study_plan, onboarding_completed)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING *`,
      [
        req.user.id,
        b.child_name,
        b.child_age ?? null,
        b.parent_relation ?? null,
        JSON.stringify(b.goals ?? []),
        JSON.stringify(b.study_plan ?? {}),
        Boolean(b.onboarding_completed),
      ]
    );

    // Every new student gets a starting progress row (mirrors Base44's implicit default).
    await pool.query('INSERT INTO progress (student_profile_id) VALUES ($1) ON CONFLICT DO NOTHING', [rows[0].id]);

    res.status(201).json(rows[0]);
  })
);

router.get(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const profile = await loadOwnedStudentProfile(req.params.id, req.user.id, req.user.role);
    res.json(profile);
  })
);

router.put(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    await loadOwnedStudentProfile(req.params.id, req.user.id, req.user.role);
    const parsed = studentProfileSchema.partial().safeParse(req.body);
    if (!parsed.success) throw badRequest('Invalid student profile payload', parsed.error.flatten());
    const b = parsed.data;

    const { rows } = await pool.query(
      `UPDATE student_profiles SET
         child_name = COALESCE($1, child_name),
         child_age = COALESCE($2, child_age),
         parent_relation = COALESCE($3, parent_relation),
         goals = COALESCE($4, goals),
         study_plan = COALESCE($5, study_plan),
         onboarding_completed = COALESCE($6, onboarding_completed)
       WHERE id = $7
       RETURNING *`,
      [
        b.child_name ?? null,
        b.child_age ?? null,
        b.parent_relation ?? null,
        b.goals ? JSON.stringify(b.goals) : null,
        b.study_plan ? JSON.stringify(b.study_plan) : null,
        b.onboarding_completed ?? null,
        req.params.id,
      ]
    );
    res.json(rows[0]);
  })
);

router.delete(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    await loadOwnedStudentProfile(req.params.id, req.user.id, req.user.role);
    await pool.query('DELETE FROM student_profiles WHERE id = $1', [req.params.id]);
    res.json({ success: true });
  })
);

// ---------------------------------------------------------------------
// Progress (1:1 with a student profile; mirrors base44.entities.Progress)
// ---------------------------------------------------------------------

const progressSchema = z.object({
  current_level: z.number().int().min(0).max(10).optional(),
  level0_progress: z.record(z.any()).optional(),
  level1_progress: z.record(z.any()).optional(),
  level2_progress: z.record(z.any()).optional(),
  level3_progress: z.record(z.any()).optional(),
  level4_progress: z.record(z.any()).optional(),
  level5_progress: z.record(z.any()).optional(),
  level6_progress: z.record(z.any()).optional(),
  level7_progress: z.record(z.any()).optional(),
  level8_progress: z.record(z.any()).optional(),
  level9_progress: z.record(z.any()).optional(),
  level10_progress: z.record(z.any()).optional(),
  total_score: z.number().int().optional(),
  badges: z.array(z.string()).optional(),
  language_preference: z.enum(['ar', 'en', 'both']).optional(),
});

router.get(
  '/:id/progress',
  requireAuth,
  asyncHandler(async (req, res) => {
    await learningAccess(req.user, req.params.id);
    const { rows } = await pool.query('SELECT * FROM progress WHERE student_profile_id = $1', [req.params.id]);
    if (rows[0]) return res.json(rows[0]);

    const created = await pool.query(
      'INSERT INTO progress (student_profile_id) VALUES ($1) RETURNING *',
      [req.params.id]
    );
    res.json(created.rows[0]);
  })
);

router.put(
  '/:id/progress',
  requireAuth,
  asyncHandler(async (req, res) => {
    await learningAccess(req.user, req.params.id);
    const parsed = progressSchema.safeParse(req.body);
    if (!parsed.success) throw badRequest('Invalid progress payload', parsed.error.flatten());
    const b = parsed.data;
    if (enforced() && req.user.role !== 'admin') {
      const access = await learningAccess(req.user, req.params.id);
      if (access.access_mode === 'individual_free') {
        const saved = await withTransaction(async (db) => {
          await db.query('SELECT id FROM student_profiles WHERE id=$1 FOR UPDATE', [req.params.id]);
          const latest = await learningAccess(req.user, req.params.id, db);
          if (latest.access_mode !== 'individual_free') throw forbidden('تغيرت صلاحية الباقة، حاول مرة أخرى');
          await db.query('INSERT INTO progress (student_profile_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.params.id]);
          const { rows } = await db.query('SELECT * FROM progress WHERE student_profile_id=$1 FOR UPDATE', [req.params.id]);
          const merged = mergeFreeProgress(b, rows[0]);
          if (!merged) throw forbidden('التدريب المجاني متاح لمجموعة الحيوانات فقط');
          const result = await db.query(
            'UPDATE progress SET level1_progress=$2::jsonb, language_preference=COALESCE($3, language_preference) WHERE student_profile_id=$1 RETURNING *',
            [req.params.id, JSON.stringify(merged), b.language_preference ?? null]
          );
          return result.rows[0];
        });
        return res.json(saved);
      }
      if (access.status === 'archived' || !access.allowed_levels.length) throw forbidden('لا توجد مستويات متاحة للتدريب');
      const old = await pool.query('SELECT * FROM progress WHERE student_profile_id=$1', [req.params.id]);
      for (let level = 0; level <= 10; level++) {
        const key = `level${level}_progress`;
        if (b[key] !== undefined && !isDeepStrictEqual(b[key], old.rows[0]?.[key] || {})) await requireLearning(req.user, req.params.id, level);
      }
      if (b.current_level !== undefined && b.current_level !== old.rows[0]?.current_level) await requireLearning(req.user, req.params.id, b.current_level);
    }

    const { rows } = await pool.query(
      `INSERT INTO progress (
    student_profile_id,
    current_level,
    level0_progress,
    level1_progress,
    level2_progress,
    level3_progress,
    level4_progress,
    level5_progress,
    level6_progress,
    level7_progress,
    level8_progress,
    level9_progress,
    level10_progress,
    total_score,
    badges,
    language_preference
  )
  VALUES (
    $1,
    COALESCE($2, 0),
    COALESCE($3, '{}'::jsonb),
    COALESCE($4, '{}'::jsonb),
    COALESCE($5, '{}'::jsonb),
    COALESCE($6, '{}'::jsonb),
    COALESCE($7, '{}'::jsonb),
    COALESCE($8, '{}'::jsonb),
    COALESCE($9, '{}'::jsonb),
    COALESCE($10, '{}'::jsonb),
    COALESCE($11, '{}'::jsonb),
    COALESCE($12, '{}'::jsonb),
    COALESCE($13, '{}'::jsonb),
    COALESCE($14, 0),
    COALESCE($15, '[]'::jsonb),
    COALESCE($16, 'both')
  )
  ON CONFLICT (student_profile_id) DO UPDATE SET
    current_level = COALESCE($2, progress.current_level),
    level0_progress = COALESCE($3, progress.level0_progress),
    level1_progress = COALESCE($4, progress.level1_progress),
    level2_progress = COALESCE($5, progress.level2_progress),
    level3_progress = COALESCE($6, progress.level3_progress),
    level4_progress = COALESCE($7, progress.level4_progress),
    level5_progress = COALESCE($8, progress.level5_progress),
    level6_progress = COALESCE($9, progress.level6_progress),
    level7_progress = COALESCE($10, progress.level7_progress),
    level8_progress = COALESCE($11, progress.level8_progress),
    level9_progress = COALESCE($12, progress.level9_progress),
    level10_progress = COALESCE($13, progress.level10_progress),
    total_score = COALESCE($14, progress.total_score),
    badges = COALESCE($15, progress.badges),
    language_preference = COALESCE($16, progress.language_preference)
  RETURNING *`,
      [
        req.params.id,
        b.current_level ?? null,

        b.level0_progress
          ? JSON.stringify(b.level0_progress)
          : null,

        b.level1_progress
          ? JSON.stringify(b.level1_progress)
          : null,

        b.level2_progress
          ? JSON.stringify(b.level2_progress)
          : null,

        b.level3_progress
          ? JSON.stringify(b.level3_progress)
          : null,

        b.level4_progress
          ? JSON.stringify(b.level4_progress)
          : null,

        b.level5_progress
          ? JSON.stringify(b.level5_progress)
          : null,

        b.level6_progress
          ? JSON.stringify(b.level6_progress)
          : null,

        b.level7_progress
          ? JSON.stringify(b.level7_progress)
          : null,

        b.level8_progress
          ? JSON.stringify(b.level8_progress)
          : null,

        b.level9_progress
          ? JSON.stringify(b.level9_progress)
          : null,

        b.level10_progress
          ? JSON.stringify(b.level10_progress)
          : null,

        b.total_score ?? null,

        b.badges
          ? JSON.stringify(b.badges)
          : null,

        b.language_preference ?? null,
      ]
    );
    res.json(rows[0]);
  })
);

// ---------------------------------------------------------------------
// Recordings (mirrors base44.entities.Recording)
// ---------------------------------------------------------------------

const recordingSchema = z.object({
  level: z.number().int().min(1).max(10),
  exercise_type: z.enum(['word', 'sentence', 'story']),
  target_text: z.string().min(1),
  audio_file_url: z.string().url().optional(),
  ai_feedback: z.record(z.any()).optional(),
  attempts: z.number().int().min(1).optional(),
  success: z.boolean().optional(),
});

router.get(
  '/:id/recordings',
  requireAuth,
  asyncHandler(async (req, res) => {
    await learningAccess(req.user, req.params.id);
    const { level, exercise_type: exerciseType } = req.query;

    const conditions = ['student_profile_id = $1'];
    const params = [req.params.id];
    if (level) {
      params.push(Number(level));
      conditions.push(`level = $${params.length}`);
    }
    if (exerciseType) {
      params.push(exerciseType);
      conditions.push(`exercise_type = $${params.length}`);
    }

    const { rows } = await pool.query(
      `SELECT * FROM recordings WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`,
      params
    );
    res.json(rows);
  })
);
router.get(
  '/:id/recordings/:recordingId/audio',
  requireAuth,
  asyncHandler(async (req, res) => {
    const access = await learningAccess(req.user, req.params.id);
    if (access.assigned_teacher && !access.owner && req.user.role !== 'admin' && req.query.format !== 'blob') {
      throw badRequest('استخدم التشغيل الآمن للتسجيل داخل المنصة');
    }

    const { rows } = await pool.query(
      `SELECT id, audio_file_url
       FROM recordings
       WHERE id = $1
         AND student_profile_id = $2
       LIMIT 1`,
      [
        req.params.recordingId,
        req.params.id
      ]
    );

    const recording = rows[0];

    if (!recording) {
      return res.status(404).json({
        message: 'Recording not found'
      });
    }

    if (!recording.audio_file_url) {
      return res.status(404).json({
        message: 'Recording has no audio file'
      });
    }

    const objectName = resolveChildRecordingObjectName(
      recording.audio_file_url,
      config.gcsBucketName,
      req.params.id,
      config.gcsPublicBaseUrl,
    );
    if (!objectName) throw forbidden('التسجيل الصوتي غير متاح لهذا الطفل');
    res.set('Cache-Control', 'private, no-store, max-age=0');
    // New clients fetch authorized bytes and create an ephemeral local Blob URL.
    // Keep the previous signed URL response for any older clients.
    if (req.query.format === 'blob') {
      try {
        const { buffer, contentType } = await downloadRecordingAudio(objectName);
        res.set('X-Content-Type-Options', 'nosniff');
        res.type(contentType);
        return res.send(buffer);
      } catch (error) {
        if (Number(error?.code) === 404) {
          return res.status(404).json({ success: false, error: 'الملف الصوتي غير موجود' });
        }
        throw error;
      }
    }
    const signedUrl = await getSignedReadUrl(objectName, 15);

    res.json({
      success: true,
      audio_url: signedUrl,
      expires_in_minutes: 15
    });
  })
);
router.post(
  '/:id/recordings/audio',
  requireAuth,
  recordingUpload.single('audio'),
  asyncHandler(async (req, res) => {
    const access = await learningAccess(req.user, req.params.id);

    if (enforced() && req.user.role !== 'admin' && access.access_mode === 'individual_free') {
      if (req.body.level !== '1' || !isFreeAnimalWord(req.body.targetText)) {
        throw forbidden('التسجيل المجاني متاح لكلمات الحيوانات فقط');
      }
      if (!req.file || req.file.size <= 0 || req.file.size > 2 * 1024 * 1024 || !/^audio\/(webm|ogg|mp4|wav|mpeg|x-wav|aac|flac)(;.*)?$/i.test(req.file.mimetype || '')) {
        throw badRequest('ملف التسجيل غير صالح');
      }
      if (!await consumeFreeQuota(req.user.id, 'upload', pool)) {
        return res.status(429).json({ success: false, error: 'وصلت للحد اليومي لحفظ التسجيل المجاني أو لم يتم تفعيله بعد' });
      }
    }

    if (!req.file) {
      throw badRequest('No audio file provided');
    }

    const mimeType = (req.file.mimetype || 'audio/webm').split(';')[0].toLowerCase();

    const extensionMap = {
      'audio/webm': 'webm',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
      'audio/aac': 'aac',
      'audio/mpeg': 'mp3',
      'audio/mp4': 'm4a',
      'audio/ogg': 'ogg',
      'audio/flac': 'flac',
    };

    const extension = extensionMap[mimeType] || 'webm';

    const audioFileUrl = await uploadBuffer(
      req.file.buffer,
      mimeType,
      extension,
      `recordings/${req.params.id}`
    );

    res.status(201).json({
      success: true,
      audio_file_url: audioFileUrl
    });
  })
)

router.post(
  '/:id/recordings',
  requireAuth,
  asyncHandler(async (req, res) => {
    const access = await learningAccess(req.user, req.params.id);
    const parsed = recordingSchema.safeParse(req.body);
    if (!parsed.success) throw badRequest('Invalid recording payload', parsed.error.flatten());
    const b = parsed.data;
    if (enforced() && req.user.role !== 'admin' && access.access_mode === 'individual_free') {
      if (!freeRecordingAllowed(b)) throw forbidden('التسجيل المجاني متاح لكلمات الحيوانات فقط');
      if (b.audio_file_url && !isFreeRecordingUrl(b.audio_file_url, config.gcsBucketName, req.params.id)) {
        throw forbidden('رابط التسجيل غير متاح لهذا الطفل');
      }
      if (!await consumeFreeQuota(req.user.id, 'recording', pool)) {
        return res.status(429).json({ success: false, error: 'وصلت للحد اليومي لحفظ التسجيل المجاني أو لم يتم تفعيله بعد' });
      }
    } else {
      await requireLearning(req.user, req.params.id, b.level);
    }

    const { rows } = await pool.query(
      `INSERT INTO recordings
         (student_profile_id, level, exercise_type, target_text, audio_file_url, ai_feedback, attempts, success)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING *`,
      [
        req.params.id,
        b.level,
        b.exercise_type,
        b.target_text,
        b.audio_file_url ?? null,
        JSON.stringify(b.ai_feedback ?? {}),
        b.attempts ?? 1,
        Boolean(b.success),
      ]
    );
    res.status(201).json(rows[0]);
  })
);
// Save the colors game's best score and award only its improvement.
router.post(
  '/:id/colors-result',
  requireAuth,
  asyncHandler(async (req, res) => {
    await learningAccess(req.user, req.params.id);

    const parsed = z.object({
      score: z.number().int().min(0).max(200).multipleOf(10),
    }).safeParse(req.body);

    if (!parsed.success) {
      throw badRequest('Invalid colors score', parsed.error.flatten());
    }

    await requireLearning(req.user, req.params.id, 3);
    const gameScore = parsed.data.score;

    const result = await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO progress (student_profile_id)
         VALUES ($1)
         ON CONFLICT (student_profile_id) DO NOTHING`,
        [req.params.id]
      );

      const { rows } = await client.query(
        `SELECT total_score, level3_progress
         FROM progress
         WHERE student_profile_id = $1
         FOR UPDATE`,
        [req.params.id]
      );

      const progress = rows[0];
      const level3 = progress.level3_progress || {};
      const game = level3.colors_game || {};

      const storedBest = Number(game.best_score);
      const previousBest =
        Number.isFinite(storedBest) && storedBest >= 0
          ? storedBest
          : 0;

      const bestScore = Math.max(previousBest, gameScore);
      const awardedPoints = bestScore - previousBest;

      const nextLevel3 = {
        ...level3,
        colors_game: {
          ...game,
          completed: Boolean(game.completed) || gameScore >= 200,
          last_score: gameScore,
          best_score: bestScore,
        },
      };

      const updated = await client.query(
        `UPDATE progress
         SET level3_progress = $2::jsonb,
             total_score = COALESCE(total_score, 0) + $3
         WHERE student_profile_id = $1
         RETURNING total_score`,
        [
          req.params.id,
          JSON.stringify(nextLevel3),
          awardedPoints,
        ]
      );

      return {
        best_score: bestScore,
        awarded_points: awardedPoints,
        total_score: updated.rows[0].total_score,
      };
    });

    res.json(result);
  })
);


// Completed free animal quiz. Answers (not a client-supplied score) determine
// the result. Row locks serialize the best-score delta with other free writes.
router.post(
  '/:id/animal-quiz-result',
  requireAuth,
  asyncHandler(async (req, res) => {
    const access = await learningAccess(req.user, req.params.id);
    if (!access.enforced || !access.owner || access.access_mode !== 'individual_free' ||
        !access.free_groups?.includes('level1.animals')) {
      throw forbidden('اختبار الحيوانات المجاني غير متاح لهذا الملف');
    }
    const parsed = z.object({
      group: z.string().min(1).max(20),
      answers: z.array(z.object({
        target: z.string().min(1).max(64),
        selected: z.string().min(1).max(64),
      }).strict()).min(1).max(14),
    }).strict().safeParse(req.body);
    if (!parsed.success || !scoreFreeAnimalQuiz(parsed.data.group, parsed.data.answers)) {
      throw badRequest('Invalid animal quiz answers');
    }
    const { group, answers } = parsed.data;
    const result = await withTransaction(async (db) => {
      await db.query('SELECT id FROM student_profiles WHERE id=$1 FOR UPDATE', [req.params.id]);
      const latest = await learningAccess(req.user, req.params.id, db);
      if (!latest.enforced || !latest.owner || latest.access_mode !== 'individual_free' ||
          !latest.free_groups?.includes('level1.animals')) {
        throw forbidden('تغيرت صلاحية الباقة، حاول مرة أخرى');
      }
      await db.query('INSERT INTO progress (student_profile_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.params.id]);
      const { rows } = await db.query(
        'SELECT total_score, level1_progress FROM progress WHERE student_profile_id=$1 FOR UPDATE',
        [req.params.id]
      );
      const { level1_progress, ...summary } = mergeFreeAnimalQuiz(rows[0].level1_progress || {}, group, answers);
      const updated = await db.query(
        'UPDATE progress SET level1_progress=$2::jsonb, total_score=COALESCE(total_score,0)+$3 WHERE student_profile_id=$1 RETURNING total_score',
        [req.params.id, JSON.stringify(level1_progress), summary.awarded_points]
      );
      return { ...summary, total_score: updated.rows[0].total_score };
    });
    res.json(result);
  })
);

export default router;
