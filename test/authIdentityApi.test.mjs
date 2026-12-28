import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';

const conditions = process.execArgv;
const realPostgres = conditions.includes('--conditions=postgres-test');
assert.ok(realPostgres || conditions.includes('--conditions=test'), 'Use a test condition; never real Firebase');
if (realPostgres) {
  assert.equal(process.env.PROPELEDU_AUTH_API_TEST, '1', 'Use npm run test:postgres');
  assert.equal(new URL(process.env.DATABASE_URL).pathname, '/propeledu_test');
}
process.env.AUTH_REQUIRE_VERIFIED_EMAIL = 'false';
const { pool } = await import('../src/db.js');
try {
  if (realPostgres) {
    const result = await pool.query('SELECT current_database() AS name');
    assert.equal(result.rows[0]?.name, 'propeledu_test');
  }
  const { createApp } = await import('../src/app.js');
  const { getAuthUserByEmail } = await import('../src/services/firebaseAdmin.js');
  const api = request(createApp());
  const id = randomUUID();
  const email = label => `auth-${label}-${id}@example.com`;
  const token = (email, uid, verified = true) => `${email}|${uid}${verified ? '' : '|unverified'}`;
  const auth = (req, value) => req.set('Authorization', `Bearer ${value}`);
  const login = value => auth(api.get('/api/auth/me'), value);
  const expect = async (pending, status, code) => {
    const res = await pending;
    assert.equal(res.status, status, JSON.stringify(res.body));
    if (code) assert.equal(res.body.details?.code, code);
    return res.body;
  };
  const uid = `auth-${id}`;
  const newEmail = email('new');
  const unverified = token(newEmail, uid, false);
  const verified = token(newEmail, uid);
  await expect(login(unverified), 403, 'EMAIL_VERIFICATION_REQUIRED');
  await expect(auth(api.get('/api/student-profiles'), unverified), 403, 'EMAIL_VERIFICATION_REQUIRED');
  const notCreated = await pool.query('SELECT id FROM users WHERE email=$1', [newEmail]);
  assert.equal(notCreated.rows.length, 0);
  const owner = (await expect(login(verified), 200)).user;
  assert.equal(owner.emailVerified, true);
  await expect(login(unverified), 403, 'EMAIL_VERIFICATION_REQUIRED');
  await expect(login(token(newEmail, `foreign-${id}`)), 403, 'AUTH_IDENTITY_CONFLICT');
  await expect(login(token(email('changed'), uid)), 403, 'AUTH_IDENTITY_CONFLICT');
  assert.equal((await expect(login(verified), 200)).user.id, owner.id);
  console.log('PASS: API blocks new unverified users and UID replacement');

  const legacyEmail = email('legacy');
  const legacy = await pool.query(
    'INSERT INTO users(email, auth_provider_id, role) VALUES($1,NULL,$2) RETURNING id',
    [legacyEmail, 'user'],
  );
  const legacyUid = `legacy-${id}`;
  await expect(login(token(legacyEmail, legacyUid, false)), 403, 'EMAIL_VERIFICATION_REQUIRED');
  assert.equal((await expect(login(token(legacyEmail, legacyUid)), 200)).user.id, legacy.rows[0].id);
  await expect(login(token(legacyEmail, legacyUid, false)), 403, 'EMAIL_VERIFICATION_REQUIRED');
  const oldEmail = email('old');
  const oldUid = `old-${id}`;
  await pool.query('INSERT INTO users(email,auth_provider_id) VALUES($1,$2)', [oldEmail, oldUid]);
  assert.equal((await expect(login(token(oldEmail, oldUid, false)), 200)).user.emailVerified, false);
  process.env.AUTH_REQUIRE_VERIFIED_EMAIL = 'true';
  await expect(login(token(oldEmail, oldUid, false)), 403, 'EMAIL_VERIFICATION_REQUIRED');
  process.env.AUTH_REQUIRE_VERIFIED_EMAIL = 'false';
  console.log('PASS: verified legacy binding and strict-mode compatibility');

  // This test uses only test Firebase Admin, never a real identity provider.
  const workspace = await pool.query(
    "INSERT INTO care_workspaces(name,kind) VALUES($1,'center') RETURNING id",
    [`Auth test ${id}`],
  );
  const workspaceId = workspace.rows[0].id;
  await pool.query(
    "INSERT INTO care_members(workspace_id,user_id,role,active) VALUES($1,$2,'manager',true)",
    [workspaceId, owner.id],
  );
  const teacherEmail = email('teacher');
  const teacher = await expect(auth(api.post(`/api/care/workspaces/${workspaceId}/members`), verified)
    .send({ email: teacherEmail, password: 'Example-test-123!' }), 201);
  const teacherIdentity = await getAuthUserByEmail(teacherEmail);
  assert.equal(teacherIdentity.emailVerified, false);
  const teacherUid = teacherIdentity.uid;
  await expect(login(token(teacherEmail, teacherUid, false)), 403, 'EMAIL_VERIFICATION_REQUIRED');
  assert.equal((await expect(login(token(teacherEmail, teacherUid)), 200)).user.id, teacher.teacher.user_id);
  await expect(auth(api.post(`/api/care/workspaces/${workspaceId}/members`), verified)
    .send({ email: teacherEmail }), 200);
  console.log('PASS: managed teacher is not silently pre-verified and addition is repeatable');
  console.log('ALL AUTH IDENTITY API CHECKS PASSED');
} finally {
  await pool.end();
}
