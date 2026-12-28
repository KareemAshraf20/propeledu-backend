import { AppError } from '../utils/AppError.js';

const verificationRequired = () =>
  new AppError('Email verification required', 403, { code: 'EMAIL_VERIFICATION_REQUIRED' });
const identityConflict = () =>
  new AppError('Account identity could not be confirmed', 403, { code: 'AUTH_IDENTITY_CONFLICT' });

const fields = 'id, email, role, gender, auth_provider_id, email_verification_required';

/**
 * Firebase UID is the stable identity. Email is only a migration/provisioning
 * aid, never permission to replace an already bound UID.
 */
export async function resolveLocalUser(db, decoded, {
  bootstrapAdminEmails = [],
  requireVerifiedEmail = false,
} = {}) {
  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  const uid = decoded.uid;
  const verified = decoded.emailVerified === true;
  if (!email || typeof uid !== 'string' || !uid) {
    throw new AppError('Token has no usable identity', 401);
  }

  // Re-read after losing a concurrent insert or initial legacy bind.
  // No conflict path is permitted to overwrite another user's identity.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { rows } = await db.query(
      `SELECT ${fields} FROM users
       WHERE auth_provider_id = $1 OR lower(email) = $2`,
      [uid, email],
    );
    if (rows.length > 1) throw identityConflict();
    const existing = rows[0];

    if (existing) {
      if (existing.email.trim().toLowerCase() !== email ||
          (existing.auth_provider_id !== null && existing.auth_provider_id !== uid)) {
        throw identityConflict();
      }
      if (existing.auth_provider_id === uid) {
        if (!verified && (requireVerifiedEmail || existing.email_verification_required)) {
          throw verificationRequired();
        }
        return publicIdentity(existing, uid, verified);
      }

      // A legacy row without a UID can be claimed only with verified email.
      if (!verified) throw verificationRequired();
      try {
        const bound = await db.query(
          `UPDATE users SET auth_provider_id = $1, email_verification_required = true
           WHERE id = $2 AND auth_provider_id IS NULL AND lower(email) = $3
           RETURNING ${fields}`,
          [uid, existing.id, email],
        );
        if (bound.rows[0]) return publicIdentity(bound.rows[0], uid, verified);
      } catch (error) {
        if (error?.code !== '23505') throw error;
      }
      continue;
    }

    // No local account or privileged bootstrap role before proof of email.
    if (!verified) throw verificationRequired();
    const role = bootstrapAdminEmails.includes(email) ? 'admin' : 'user';
    const inserted = await db.query(
      `INSERT INTO users (email, auth_provider_id, role, email_verification_required)
       VALUES ($1, $2, $3, true)
       ON CONFLICT DO NOTHING
       RETURNING ${fields}`,
      [email, uid, role],
    );
    if (inserted.rows[0]) return publicIdentity(inserted.rows[0], uid, verified);
  }

  throw identityConflict();
}

function publicIdentity(row, uid, verified) {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    gender: row.gender,
    firebaseUid: uid,
    emailVerified: verified,
  };
}
