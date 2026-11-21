import { pool } from '../db.js';
import { notFound, forbidden } from './AppError.js';

/**
 * Loads a student_profiles row and throws if it doesn't exist or doesn't
 * belong to `userId` (unless `userRole` is 'admin').
 */
export async function loadOwnedStudentProfile(studentProfileId, userId, userRole) {
  const { rows } = await pool.query('SELECT * FROM student_profiles WHERE id = $1', [studentProfileId]);
  const profile = rows[0];
  if (!profile) throw notFound('Student profile');
  if (userRole !== 'admin' && profile.user_id !== userId) {
    throw forbidden('You do not have access to this student profile');
  }
  return profile;
}
