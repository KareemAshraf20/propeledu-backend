import { pool } from '../db.js';
import { config } from '../config.js';
import { unauthorized, forbidden } from '../utils/AppError.js';
import { verifyIdToken as defaultVerifyIdToken } from '../services/firebaseAdmin.js';

/**
 * Finds (or auto-provisions) the local `users` row for a verified Firebase
 * identity, and returns it in the shape controllers/routes expect.
 */
async function resolveLocalUser({ email, uid }) {
  const normalizedEmail = email.trim().toLowerCase();

  const existing = await pool.query('SELECT id, email, role, gender FROM users WHERE email = $1', [
    normalizedEmail,
  ]);
  if (existing.rows[0]) {
    // Keep auth_provider_id in sync in case this is the user's first login
    // since the Base44 migration (where it was left null).
    await pool.query('UPDATE users SET auth_provider_id = $1 WHERE id = $2', [uid, existing.rows[0].id]);
    return existing.rows[0];
  }

  const role = config.bootstrapAdminEmails.includes(normalizedEmail) ? 'admin' : 'user';
  const inserted = await pool.query(
    `INSERT INTO users (email, auth_provider_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET auth_provider_id = EXCLUDED.auth_provider_id
     RETURNING id, email, role, gender`,
    [normalizedEmail, uid, role]
  );
  return inserted.rows[0];
}

/**
 * Factory so the token verifier can be swapped out in tests. In normal
 * operation, use the exported `requireAuth` / `optionalAuth` below.
 */
export function createAuthMiddlewares(verifyIdTokenFn = defaultVerifyIdToken) {
  async function authenticate(req) {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) return null;

    // Only failures in verifying the token itself count as "unauthorized".
    let decoded;
    try {
      decoded = await verifyIdTokenFn(token);
    } catch (error) {
      console.error('Firebase token verification failed:', error);
      throw unauthorized('Invalid or expired token');
    }
    if (!decoded.email) throw unauthorized('Token has no associated email');

    // A failure here (e.g. DB unavailable) is a real server error, not an
    // auth problem — let it propagate as-is so it surfaces as a 500.
    const user = await resolveLocalUser(decoded);
    return { ...user, firebaseUid: decoded.uid };
  }

  const requireAuth = async (req, res, next) => {
    try {
      const user = await authenticate(req);
      if (!user) throw unauthorized('Missing or invalid Authorization header');
      req.user = user;
      next();
    } catch (err) {
      next(err);
    }
  };

  // For endpoints the original app exposed to logged-out visitors too
  // (e.g. textToSpeechOpenAI, wordTeacher) — attaches req.user if a valid
  // token is present, otherwise continues with req.user = null.
  const optionalAuth = async (req, res, next) => {
    try {
      req.user = await authenticate(req);
      next();
    } catch (err) {
      if (err.statusCode === 401) {
        req.user = null;
        return next();
      }
      next(err);
    }
  };

  return { requireAuth, optionalAuth };
}

export const { requireAuth, optionalAuth } = createAuthMiddlewares();

export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return next(forbidden('Admin access required'));
  next();
}
