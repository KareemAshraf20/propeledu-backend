import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const router = Router();

// Mirrors base44.auth.me(): the auth middleware already resolves/auto-provisions
// the local user record from the verified Firebase token, so this just returns it
// together with the profiles owned by that user.
router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { rows: profiles } = await pool.query(
      'SELECT * FROM student_profiles WHERE user_id = $1 ORDER BY created_at ASC',
      [req.user.id]
    );
    res.json({ user: req.user, studentProfiles: profiles });
  })
);

export default router;
