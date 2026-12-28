import { pool } from '../db.js';
import { config } from '../config.js';
import { unauthorized, forbidden } from '../utils/AppError.js';
import { verifyIdToken as defaultVerifyIdToken } from '../services/firebaseAdmin.js';

import { resolveLocalUser } from '../services/authIdentity.js';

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
    return resolveLocalUser(pool, decoded, {
      bootstrapAdminEmails: config.bootstrapAdminEmails,
      requireVerifiedEmail: process.env.AUTH_REQUIRE_VERIFIED_EMAIL === 'true',
    });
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
