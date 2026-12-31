import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { z } from 'zod';
import { badRequest } from '../utils/AppError.js';
import { getAdminOverview, listAdminAccounts, listAdminAccountChildren } from '../services/adminAnalytics.js';

const router = Router();

// Mirrors Base44's getAllClients function: admin-only dump of all
// student profiles + recordings for the internal dashboard.
router.get(
  '/clients',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [profiles, recordings] = await Promise.all([
      pool.query(`
        SELECT
          sp.*,
          sp.created_at AS created_date,
          u.email AS created_by,
          (
            SELECT COUNT(*)::integer
            FROM recordings r
            WHERE r.student_profile_id = sp.id
          ) AS recording_count
        FROM student_profiles sp
        LEFT JOIN users u ON u.id = sp.user_id
        ORDER BY sp.created_at DESC
        LIMIT 500
      `),

      pool.query(`
        SELECT
          r.*,
          r.created_at AS created_date,
          u.email AS student_email
        FROM recordings r
        LEFT JOIN student_profiles sp
          ON sp.id = r.student_profile_id
        LEFT JOIN users u
          ON u.id = sp.user_id
        ORDER BY r.created_at DESC
        LIMIT 1000
      `),
    ]);

    res.json({
      profiles: profiles.rows,
      recordings: recordings.rows,
    });
  })
);

router.get(
  '/dashboard',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [users, progress, recordings] = await Promise.all([
      pool.query(`
  SELECT
    id,
    email,
    NULL::text AS full_name,
    gender,
    role,
    created_at AS created_date
  FROM users
  ORDER BY created_at DESC
  LIMIT 500
`),
      pool.query(`
        SELECT
          p.*,
          u.email AS created_by
        FROM progress p
        JOIN student_profiles sp
          ON sp.id = p.student_profile_id
        JOIN users u
          ON u.id = sp.user_id
        ORDER BY p.created_at DESC
        LIMIT 1000
      `),

      pool.query(`
        SELECT
          r.*,
          u.email AS student_email
        FROM recordings r
        JOIN student_profiles sp
          ON sp.id = r.student_profile_id
        JOIN users u
          ON u.id = sp.user_id
        ORDER BY r.created_at DESC
        LIMIT 1000
      `),
    ]);

    res.json({
      users: users.rows,
      progress: progress.rows,
      recordings: recordings.rows,
    });
  })
);

// Separate versioned reporting routes keep the existing clients/dashboard contract.
const pageSchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const accountSchema = pageSchema.extend({ search: z.string().trim().max(255).default('') });
function validated(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) throw badRequest('Invalid analytics parameters');
  return result.data;
}
function privateReport(req, res, next) {
  res.set('Cache-Control', 'private, no-store');
  next();
}

router.get('/overview', requireAuth, requireAdmin, privateReport,
  asyncHandler(async (req, res) => {
    const { days } = validated(z.object({ days: z.enum(['7','30','90']).default('30') }), req.query);
    res.json(await getAdminOverview(Number(days)));
  })
);
// Search is POST-only so email strings are not in default access logs. This is read-only.
router.post('/overview/accounts', requireAuth, requireAdmin, privateReport,
  asyncHandler(async (req, res) => {
    const filters = validated(accountSchema, req.body);
    res.json(await listAdminAccounts({ ...filters, search: filters.search.toLowerCase() }));
  })
);
router.get('/overview/accounts/:accountId/children', requireAuth, requireAdmin, privateReport,
  asyncHandler(async (req, res) => {
    const accountId = validated(z.string().uuid(), req.params.accountId);
    const { page, limit } = validated(pageSchema, req.query);
    res.json(await listAdminAccountChildren(accountId, page, limit));
  })
);
router.get('/overview/accounts/:accountId/children/:childId/recordings', requireAuth, requireAdmin, privateReport,
  asyncHandler(async (req, res) => {
    const { accountId, childId } = validated(z.object({ accountId:z.string().uuid(), childId:z.string().uuid() }), req.params);
    const { rows } = await pool.query(`SELECT r.id,r.level,r.exercise_type,r.target_text,r.attempts,r.success,r.created_at,r.ai_feedback
      FROM recordings r JOIN student_profiles s ON s.id=r.student_profile_id
      WHERE s.user_id=$1 AND s.id=$2 ORDER BY r.created_at DESC,r.id ASC LIMIT 10`, [accountId, childId]);
    res.json({ recordings: rows.map(({ ai_feedback, ...r }) => ({ ...r, score: typeof ai_feedback?.score === 'number' && Number.isFinite(ai_feedback.score) ? ai_feedback.score : null })) });
  })
);

export default router;
