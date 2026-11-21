import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';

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

export default router;
