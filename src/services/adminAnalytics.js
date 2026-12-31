// Read-only admin reporting. No client-side sampling, no audio/prompt exports.
import { pool } from '../db.js';

const DAY = 86400000;
const allowedDays = new Set([7, 30, 90]);

export function analyticsWindow(days = 30, now = new Date()) {
  if (!allowedDays.has(days)) throw new RangeError('Unsupported reporting window');
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return {
    days,
    start: new Date(today - (days - 1) * DAY),
    end: new Date(today + DAY),
    asOf: now,
  };
}

const counts = (row = {}) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value ?? 0)]));
const one = async (db, sql, args = []) => counts((await db.query(sql, args)).rows[0]);
const rows = async (db, sql, args = []) => (await db.query(sql, args)).rows;
const dayKey = value => new Date(value).toISOString().slice(0, 10);

export function makeDailySeries(window, users, children, recordings) {
  const maps = [users, children, recordings].map(src => new Map(src.map(row => [dayKey(row.day), Number(row.total)])));
  return Array.from({ length: window.days }, (_, i) => {
    const date = dayKey(window.start.getTime() + i * DAY);
    return { date, users: maps[0].get(date) || 0, children: maps[1].get(date) || 0, recordings: maps[2].get(date) || 0 };
  });
}

// Names are internal constants, never supplied by a request.
const dailyQuery = table => `
  SELECT date_trunc('day', created_at, 'UTC') AS day, count(*)::int AS total
  FROM ${table} WHERE created_at >= $1 AND created_at < $2
  GROUP BY date_trunc('day', created_at, 'UTC') ORDER BY day`;

export async function getAdminOverview(days, db = pool, now = new Date()) {
  const window = analyticsWindow(days, now);
  const range = [window.start, window.end];
  // Only count currently stored records. Deleted records are not reconstructed.
  const [
    accounts, children, workspaces, members, recorded, progress, levels,
    linked, packages, packageTypes, goals, sessions, freeUsage,
    dailyAccounts, dailyChildren, dailyRecordings,
  ] = await Promise.all([
    one(db, `SELECT count(*)::int AS total,
      count(CASE WHEN role='admin' THEN 1 END)::int AS admins,
      count(CASE WHEN created_at >= $1 AND created_at < $2 THEN 1 END)::int AS new_in_period
      FROM users`, range),
    one(db, `SELECT count(*)::int AS total,
      count(DISTINCT user_id)::int AS owners,
      count(CASE WHEN onboarding_completed THEN 1 END)::int AS onboarded,
      count(CASE WHEN created_at >= $1 AND created_at < $2 THEN 1 END)::int AS new_in_period
      FROM student_profiles`, range),
    one(db, `SELECT count(*)::int AS total,
      count(CASE WHEN active THEN 1 END)::int AS active,
      count(CASE WHEN kind='center' THEN 1 END)::int AS centers,
      count(CASE WHEN kind='center' AND active THEN 1 END)::int AS active_centers
      FROM care_workspaces`),
    rows(db, `SELECT m.role, count(DISTINCT m.user_id)::int AS total
      FROM care_members m JOIN care_workspaces w ON w.id=m.workspace_id
      WHERE m.active AND w.active GROUP BY m.role`),
    one(db, `SELECT count(*)::int AS total,
      count(CASE WHEN r.success THEN 1 END)::int AS successful,
      count(CASE WHEN r.created_at >= $1 AND r.created_at < $2 THEN 1 END)::int AS in_period,
      count(CASE WHEN r.success AND r.created_at >= $1 AND r.created_at < $2 THEN 1 END)::int AS successful_in_period,
      count(DISTINCT CASE WHEN r.created_at >= $1 AND r.created_at < $2 THEN r.student_profile_id END)::int AS children_in_period,
      count(DISTINCT CASE WHEN r.created_at >= $1 AND r.created_at < $2 THEN s.user_id END)::int AS owners_in_period
      FROM recordings r JOIN student_profiles s ON s.id=r.student_profile_id`, range),
    one(db, `SELECT count(*)::int AS tracked_children,
      count(CASE WHEN total_score > 0 THEN 1 END)::int AS children_with_points,
      COALESCE(avg(total_score),0)::float AS average_points
      FROM progress`),
    rows(db, `SELECT current_level AS level, count(*)::int AS total FROM progress GROUP BY current_level ORDER BY current_level`),
    rows(db, `SELECT status, count(*)::int AS total FROM care_students GROUP BY status`),
    one(db, `SELECT count(*)::int AS configured,
      count(CASE WHEN expires_at IS NULL OR expires_at > $1 THEN 1 END)::int AS valid,
      count(CASE WHEN expires_at <= $1 THEN 1 END)::int AS expired,
      count(CASE WHEN (expires_at IS NULL OR expires_at > $1) AND ai_enabled THEN 1 END)::int AS ai_enabled,
      count(CASE WHEN (expires_at IS NULL OR expires_at > $1) AND specialist_enabled THEN 1 END)::int AS specialist_enabled,
      count(CASE WHEN expires_at > $1 AND expires_at <= $2 THEN 1 END)::int AS expiring_soon
      FROM care_entitlements`, [now, new Date(now.getTime() + 7 * DAY)]),
    rows(db, `SELECT package_type, count(*)::int AS total FROM care_entitlements
      WHERE expires_at IS NULL OR expires_at > $1 GROUP BY package_type`, [now]),
    rows(db, `SELECT status, count(*)::int AS total FROM care_goals GROUP BY status`),
    rows(db, `SELECT status, count(*)::int AS total FROM care_sessions GROUP BY status`),
    rows(db, `SELECT action, sum(used)::int AS total FROM care_free_animal_usage
      WHERE usage_day >= $1::date AND usage_day < $2::date GROUP BY action`, [dayKey(window.start), dayKey(window.end)]),
    rows(db, dailyQuery('users'), range),
    rows(db, dailyQuery('student_profiles'), range),
    rows(db, dailyQuery('recordings'), range),
  ]);
  const map = (list, key) => Object.fromEntries(list.map(item => [item[key], Number(item.total)]));
  const levelTotals = map(levels, 'level');
  return {
    schema_version: 1,
    period: { days, start: dayKey(window.start), end_inclusive: dayKey(window.end.getTime() - DAY), time_zone: 'UTC' },
    generated_at: now.toISOString(),
    accounts, children, workspaces,
    active_staff: map(members, 'role'),
    recordings: recorded,
    progress,
    current_levels: Array.from({ length: 11 }, (_, level) => ({ level, total: levelTotals[level] || 0 })),
    child_links: map(linked, 'status'),
    entitlements: { ...packages, without_record: children.total - packages.configured, valid_by_type: map(packageTypes, 'package_type') },
    goals: map(goals, 'status'),
    sessions: map(sessions, 'status'),
    free_quota_used: map(freeUsage, 'action'),
    activity: makeDailySeries(window, dailyAccounts, dailyChildren, dailyRecordings),
    coverage: { full_ai_requests: false, unique_visitors: false, session_activity: false, historical_errors: false },
  };
}

export async function listAdminAccounts({ search, page, limit }, db = pool) {
  // Escape LIKE characters; bind the search term and avoid dynamic SQL.
  const term = '%' + search.replace(/[\\%_]/g, ch => '\\' + ch) + '%';
  const result = await db.query(
    `SELECT id,email,role,created_at FROM users
      WHERE lower(email) LIKE $1
      ORDER BY created_at DESC,id ASC LIMIT $2 OFFSET $3`,
    [term, limit, (page - 1) * limit],
  );
  const total = await one(db, 'SELECT count(*)::int AS total FROM users WHERE lower(email) LIKE $1', [term]);
  // Aggregate only the requested account page. No child names or AI feedback in this list.
  const ids = result.rows.map(row => row.id);
  const placeholders = ids.map((_, i) => '$' + (i + 1)).join(',');
  const [childCounts, recordingCounts, memberships] = ids.length ? await Promise.all([
    rows(db, `SELECT s.user_id, count(*)::int AS children,
      COALESCE(sum(p.total_score),0)::float AS points
      FROM student_profiles s LEFT JOIN progress p ON p.student_profile_id=s.id
      WHERE s.user_id IN (${placeholders}) GROUP BY s.user_id`, ids),
    rows(db, `SELECT s.user_id, count(*)::int AS recordings,
      count(CASE WHEN r.success THEN 1 END)::int AS successful
      FROM recordings r JOIN student_profiles s ON s.id=r.student_profile_id
      WHERE s.user_id IN (${placeholders}) GROUP BY s.user_id`, ids),
    rows(db, `SELECT m.user_id,m.role FROM care_members m JOIN care_workspaces w ON w.id=m.workspace_id
      WHERE m.user_id IN (${placeholders}) AND m.active AND w.active GROUP BY m.user_id,m.role`, ids),
  ]) : [[], [], []];
  const byId = list => new Map(list.map(row => [row.user_id, row]));
  const childMap = byId(childCounts), recordMap = byId(recordingCounts);
  const staff = new Map();
  memberships.forEach(m => staff.set(m.user_id, [...(staff.get(m.user_id) || []), m.role]));
  return {
    page, limit, total: total.total,
    accounts: result.rows.map(user => {
      const child = childMap.get(user.id);
      const rec = recordMap.get(user.id);
      return { ...user, children: Number(child?.children || 0), points: Number(child?.points || 0),
        recordings: Number(rec?.recordings || 0), successful: Number(rec?.successful || 0),
        staff_roles: staff.get(user.id) || [] };
    }),
  };
}

// Details on demand, scoped to an account and a bounded page of its children.
export async function listAdminAccountChildren(accountId, page, limit, db = pool) {
  const [children, count] = await Promise.all([
    rows(db, `SELECT s.id,s.child_name,s.created_at,s.onboarding_completed,
      p.current_level,p.total_score,p.language_preference,p.level1_progress,p.level2_progress,p.level3_progress,p.level4_progress,p.badges
      FROM student_profiles s LEFT JOIN progress p ON p.student_profile_id=s.id
      WHERE s.user_id=$1 ORDER BY s.created_at DESC,s.id ASC LIMIT $2 OFFSET $3`,
      [accountId, limit, (page - 1) * limit]),
    one(db, 'SELECT count(*)::int AS total FROM student_profiles WHERE user_id=$1', [accountId]),
  ]);
  const ids = children.map(c => c.id);
  const placeholders = ids.map((_, i) => '$' + (i + 1)).join(',');
  const recordingCounts = ids.length ? await rows(db, `SELECT student_profile_id,
    count(*)::int AS recordings, count(CASE WHEN success THEN 1 END)::int AS successful
    FROM recordings WHERE student_profile_id IN (${placeholders}) GROUP BY student_profile_id`, ids) : [];
  const rec = new Map(recordingCounts.map(r => [r.student_profile_id, r]));
  const number = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
  return { page, limit, total: count.total, children: children.map(({ level1_progress, level2_progress, level3_progress, level4_progress, badges, ...child }) => ({
    ...child,
    words_learned: number(level1_progress?.total_words_learned),
    sentences_learned: number(level2_progress?.total_sentences_learned) + number(level3_progress?.total_sentences_learned),
    stories_completed: number(level4_progress?.total_stories_completed),
    badges_count: Array.isArray(badges) ? badges.length : 0,
    recordings: Number(rec.get(child.id)?.recordings || 0),
    successful: Number(rec.get(child.id)?.successful || 0),
  })) };
}
